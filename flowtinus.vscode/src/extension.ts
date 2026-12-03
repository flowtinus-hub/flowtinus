import { isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import { repoEntry } from '@flowtinus/core';
import { Diagnostics } from './diagnostics';
import { FLOW_EDITOR, FlowEditorProvider } from './flow-editor';
import { readText } from './fs';
import { registerLanguage } from './language';
import { registerNewCommands } from './new-files';
import { registerRenames } from './rename';
import { registerScripts } from './scripts';
import { Trees } from './tree';

const BULK = 20;
const SETTLE_MS = 200;
const SCRIPTS_CHANGED_MS = 300;

const folders = () => (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);

export function activate(context: vscode.ExtensionContext): void {
    const trees = new Trees(folders());
    const diagnostics = new Diagnostics(trees);
    const editors = new FlowEditorProvider(context.extensionUri, trees);

    const overrides = (document: vscode.TextDocument) =>
        (document.uri.scheme === 'file' && document.isDirty) || (document.uri.scheme === 'untitled' && isAbsolute(document.uri.fsPath));
    const overriding = (fsPath: string) =>
        vscode.workspace.textDocuments.find(d => overrides(d) && d.uri.fsPath.toLowerCase() === fsPath.toLowerCase());

    const overlays = () => {
        const over = new Map<string, Map<string, string>>();
        for (const document of vscode.workspace.textDocuments.filter(overrides)) {
            const at = trees.at(document.uri.fsPath);
            if (at) {
                over.set(at.tree.root, (over.get(at.tree.root) ?? new Map()).set(at.path, document.getText()));
            }
        }
        return over;
    };
    let scriptsTimer: ReturnType<typeof setTimeout> | undefined;
    const scriptsChanged = () => {
        clearTimeout(scriptsTimer);
        scriptsTimer = setTimeout(() => editors.scriptsChanged(), SCRIPTS_CHANGED_MS);
    };
    const rebuild = () => {
        const over = overlays();
        trees.all().forEach(tree => tree.rebuild(over.get(tree.root)));
        diagnostics.refreshNow();
        scriptsChanged();
    };
    const refresh = (fsPath: string) => {
        const at = trees.at(fsPath);
        if (!at) {
            return;
        }
        const text = overriding(fsPath)?.getText() ?? readText(fsPath);
        if (text === at.tree.text(at.path)) {
            return;
        }
        if (text === undefined) {
            at.tree.remove(at.path);
        } else {
            at.tree.set(at.path, text);
        }
        diagnostics.refreshSoon();
        const kind = repoEntry(at.path).kind;
        if (kind === 'script' || kind === 'project') {
            scriptsChanged();
        }
    };
    const fromDocument = (document: vscode.TextDocument) => {
        if (document.uri.scheme === 'file' || overrides(document)) {
            refresh(document.uri.fsPath);
        }
    };

    let pending = new Set<string>();
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onDisk = (uri: vscode.Uri) => {
        if (uri.scheme !== 'file' || /[\\/]\.git[\\/]/.test(uri.fsPath)) {
            return;
        }
        pending.add(uri.fsPath);
        clearTimeout(settle);
        settle = setTimeout(() => {
            const changed = [...pending];
            pending = new Set();
            if (changed.length >= BULK) {
                rebuild();
                return;
            }
            changed.forEach(refresh);
        }, SETTLE_MS);
    };
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const gitWatcher = vscode.workspace.createFileSystemWatcher('**/.git/{HEAD,MERGE_HEAD,ORIG_HEAD}');
    let gitTimer: ReturnType<typeof setTimeout> | undefined;
    const onGit = () => {
        clearTimeout(gitTimer);
        gitTimer = setTimeout(rebuild, SETTLE_MS);
    };

    context.subscriptions.push(
        diagnostics,
        watcher,
        gitWatcher,
        watcher.onDidCreate(onDisk),
        watcher.onDidChange(onDisk),
        watcher.onDidDelete(onDisk),
        gitWatcher.onDidCreate(onGit),
        gitWatcher.onDidChange(onGit),
        gitWatcher.onDidDelete(onGit),
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            trees.reset(folders());
            rebuild();
        }),
        vscode.workspace.onDidOpenTextDocument(fromDocument),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event.contentChanges.length > 0) {
                fromDocument(event.document);
                editors.changed(event.document);
            }
        }),
        vscode.workspace.onDidCloseTextDocument(fromDocument),
        vscode.workspace.onDidSaveTextDocument(fromDocument),
        vscode.workspace.onWillSaveTextDocument(event => editors.willSave(event)),
        vscode.window.registerCustomEditorProvider(FLOW_EDITOR, editors, {
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false,
        }),
        registerLanguage(trees),
        // a folder renamed reaches the watcher as the folder alone, not its files
        registerRenames(trees, rebuild),
        registerNewCommands(trees),
        registerScripts(trees),
        vscode.commands.registerCommand('flowtinus.reopenWithText', () =>
            vscode.commands.executeCommand('workbench.action.reopenTextEditor'),
        ),
        vscode.commands.registerCommand('flowtinus.openVisualEditor', async (uri?: vscode.Uri) => {
            const given = uri instanceof vscode.Uri ? uri : undefined;
            const active = vscode.window.activeTextEditor?.document.uri;
            const target =
                given?.scheme !== 'file' && given ? given : active && (!given || active.fsPath === given.fsPath) ? active : given;
            if (!target) {
                return;
            }
            if (target.scheme !== 'file') {
                editors.visualRequests.add(target.toString());
            }
            await vscode.commands.executeCommand('vscode.openWith', target, FLOW_EDITOR, { preview: false });
        }),
    );
    context.subscriptions.push({ dispose: () => clearTimeout(scriptsTimer) });
    vscode.workspace.textDocuments.forEach(fromDocument);
    diagnostics.refreshNow();
}

export function deactivate(): void {}
