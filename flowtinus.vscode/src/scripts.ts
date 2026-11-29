import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { handleOf, REPO_TSCONFIG, relativeScriptImports, repoTsconfig, scriptAddress } from '@flowtinus/core';
import { readRepository, writeRepoTsconfig } from '@flowtinus/core/disk';
import type { RepoTree, Trees } from './tree';

const SETTLE_MS = 300;

/** the file of the tree a script's import path (`@w/<workspace>/<project handle>/scripts/<path>`) names */
export function scriptFile(tree: RepoTree, importPath: string): string | undefined {
    const address = scriptAddress(importPath);
    if (!address) {
        return undefined;
    }
    const project = tree
        .filesOf(address.workspace)
        .flatMap(file => ('project' in file.entry ? [file.entry.project] : []))
        .find(name => handleOf(name) === address.project);
    const path = project && `${address.workspace}/projects/${project}/scripts/${address.path}.ts`;
    return path && tree.has(path) ? tree.fsPath(path) : undefined;
}

/** a script in VS Code's own editor, beside the flow that names it */
export async function openScript(tree: RepoTree | undefined, importPath: string): Promise<void> {
    const file = tree && scriptFile(tree, importPath);
    if (!file) {
        void vscode.window.showWarningMessage(`${importPath} is not a script of this tree.`);
        return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

/** a relative import in a script (an error in Problems): a quick fix to the @w/... path it points at */
class RelativeImportFix implements vscode.CodeActionProvider {
    constructor(private readonly trees: Trees) {}

    provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
        const at = document.uri.scheme === 'file' ? this.trees.at(document.uri.fsPath) : undefined;
        const ours = context.diagnostics.filter(d => d.source === 'flowtinus');
        if (!at || ours.length === 0) {
            return [];
        }
        const text = document.getText();
        const imports = relativeScriptImports(at.path, text);
        return ours.flatMap(diagnostic =>
            imports.flatMap(({ specifier, line, target }) => {
                if (target === null || line - 1 !== diagnostic.range.start.line) {
                    return [];
                }
                // `from` and the path may be on different lines: the path is the first quoted one from the import's line
                const from = document.offsetAt(new vscode.Position(line - 1, 0));
                const found = [`'${specifier}'`, `"${specifier}"`].map(quoted => text.indexOf(quoted, from)).filter(i => i >= 0);
                if (found.length === 0) {
                    return [];
                }
                const start = Math.min(...found) + 1;
                const action = new vscode.CodeAction(`Import "${target}"`, vscode.CodeActionKind.QuickFix);
                action.edit = new vscode.WorkspaceEdit();
                action.edit.replace(
                    document.uri,
                    new vscode.Range(document.positionAt(start), document.positionAt(start + specifier.length)),
                    target,
                );
                action.diagnostics = [diagnostic];
                action.isPreferred = true;
                return [action];
            }),
        );
    }
}

const folders = (path: string) => {
    try {
        return readdirSync(path, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
            .sort();
    } catch {
        return [];
    }
};

/** the workspaces and their projects' folders, as the disk has them: what the tsconfig's paths follow */
const layout = (root: string) =>
    folders(root)
        .filter(workspace => existsSync(join(root, workspace, 'workspace.yaml')))
        .map(workspace => `${workspace}/${folders(join(root, workspace, 'projects')).join('\0')}`)
        .join('\n');

const readText = (path: string) => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return undefined;
    }
};

/** the generated tsconfig.json (and the runtime's globals) of each tree, written again when a project or a workspace is added or renamed */
class Tsconfigs implements vscode.Disposable {
    private readonly layouts = new Map<string, string>();
    private readonly warned = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly trees: Trees) {}

    soon(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.now(), SETTLE_MS);
    }

    now(): void {
        clearTimeout(this.timer);
        for (const { root } of this.trees.all()) {
            const now = layout(root);
            if (this.layouts.get(root) !== now) {
                this.layouts.set(root, now);
                this.keep(root);
            }
        }
    }

    private keep(root: string) {
        try {
            const { files, workspaces } = readRepository(root);
            const wanted = repoTsconfig(files);
            if (workspaces.length === 0 || Object.entries(wanted).every(([path, text]) => readText(join(root, path)) === text)) {
                return;
            }
            const written = writeRepoTsconfig(root);
            if (!written.ok && written.refused === 'tracked' && !this.warned.has(root)) {
                this.warned.add(root);
                void vscode.window.showWarningMessage(
                    `${REPO_TSCONFIG.config} is tracked by git in ${root}: Flowtinus never overwrites it, so @w/... imports may not type check.`,
                );
            }
        } catch (error) {
            void vscode.window.showWarningMessage(`Flowtinus could not write ${REPO_TSCONFIG.config}: ${(error as Error).message}`);
        }
    }

    dispose(): void {
        clearTimeout(this.timer);
    }
}

/** scripts' types: the generated tsconfig kept up to date, and the quick fix of a relative import */
export function registerScripts(trees: Trees): vscode.Disposable {
    const tsconfigs = new Tsconfigs(trees);
    // a project or a workspace added, removed or renamed: its folder appears or goes
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    const onDisk = (uri: vscode.Uri) => {
        if (!/[\\/]\.git([\\/]|$)/.test(uri.fsPath)) {
            tsconfigs.soon();
        }
    };
    tsconfigs.now();
    return vscode.Disposable.from(
        tsconfigs,
        watcher,
        watcher.onDidCreate(onDisk),
        watcher.onDidDelete(onDisk),
        vscode.workspace.onDidChangeWorkspaceFolders(() => tsconfigs.soon()),
        vscode.languages.registerCodeActionsProvider({ scheme: 'file', language: 'typescript' }, new RelativeImportFix(trees), {
            providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
        }),
    );
}
