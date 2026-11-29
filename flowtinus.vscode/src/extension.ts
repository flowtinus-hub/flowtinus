import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { Diagnostics } from './diagnostics';
import { FLOW_EDITOR, FlowEditorProvider } from './flow-editor';
import { registerLanguage } from './language';
import { registerNewCommands } from './new-files';
import { registerRenames } from './rename';
import { registerScripts } from './scripts';
import { Trees } from './tree';

// this many files changed on disk at once is a checkout, a pull or a merge: the tree is read again whole
const BULK = 20;
const SETTLE_MS = 200;

const folders = () => (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);

const readDisk = (fsPath: string): string | undefined => {
    try {
        return readFileSync(fsPath, 'utf8');
    } catch {
        return undefined;
    }
};

export function activate(context: vscode.ExtensionContext): void {
    const trees = new Trees(folders());
    const diagnostics = new Diagnostics(trees);
    const editors = new FlowEditorProvider(context.extensionUri, trees);

    const openText = (fsPath: string) =>
        vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath.toLowerCase() === fsPath.toLowerCase());

    // the open documents' text over the disk's
    const overlays = () => {
        const over = new Map<string, Map<string, string>>();
        for (const document of vscode.workspace.textDocuments.filter(d => d.uri.scheme === 'file')) {
            const at = trees.at(document.uri.fsPath);
            if (at) {
                over.set(at.tree.root, (over.get(at.tree.root) ?? new Map()).set(at.path, document.getText()));
            }
        }
        return over;
    };
    const rebuild = () => {
        const over = overlays();
        trees.all().forEach(tree => tree.rebuild(over.get(tree.root)));
        diagnostics.now();
    };
    const fromDocument = (document: vscode.TextDocument) => {
        const at = document.uri.scheme === 'file' ? trees.at(document.uri.fsPath) : undefined;
        if (at) {
            at.tree.set(at.path, document.getText());
            diagnostics.soon();
        }
    };

    // the disk: files changed by another program (git, a terminal), a few at a time or many at once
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
            for (const fsPath of changed) {
                const at = trees.at(fsPath);
                // an open document's text is what counts while it is open
                if (!at || openText(fsPath)) {
                    continue;
                }
                const text = readDisk(fsPath);
                if (text === undefined) {
                    at.tree.remove(at.path);
                } else {
                    at.tree.set(at.path, text);
                }
            }
            diagnostics.soon();
        }, SETTLE_MS);
    };
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    // a checkout, a pull or a merge moves HEAD or the index: the tree is read again whole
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
        vscode.workspace.onDidCloseTextDocument(document => {
            const at = document.uri.scheme === 'file' ? trees.at(document.uri.fsPath) : undefined;
            if (!at) {
                return;
            }
            // closed without saving: the disk's text again
            const text = readDisk(document.uri.fsPath);
            if (text === undefined) {
                at.tree.remove(at.path);
            } else {
                at.tree.set(at.path, text);
            }
            diagnostics.soon();
        }),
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
            // a version named is that one; in a diff, the side that has the focus
            const given = uri instanceof vscode.Uri ? uri : undefined;
            const active = vscode.window.activeTextEditor?.document.uri;
            const target =
                given?.scheme !== 'file' && given ? given : active && (!given || active.fsPath === given.fsPath) ? active : given;
            if (!target) {
                return;
            }
            // a version (a side of a diff) opens read-only
            if (target.scheme !== 'file') {
                editors.visualRequests.add(target.toString());
            }
            await vscode.commands.executeCommand('vscode.openWith', target, FLOW_EDITOR, { preview: false });
        }),
    );
    vscode.workspace.textDocuments.forEach(fromDocument);
    diagnostics.now();
}

export function deactivate(): void {}
