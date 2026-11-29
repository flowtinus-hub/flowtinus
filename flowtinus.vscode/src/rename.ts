import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import { nameKey, repoRename, WORKSPACE_RENAME_REFUSED, type RepoRename } from '@flowtinus/core';
import { gitOutput } from '@flowtinus/core/disk';
import { issueLine } from './diagnostics';
import type { RepoTree, Trees } from './tree';

const WORKSPACE_RENAMED =
    'Every environment this is promoted to will refuse this commit and every one after it (its workspace has no ' +
    'workspace.yaml) until the folder has its old name back.';

type Rename = { tree: RepoTree; from: string; to: string };
type Done = Extract<RepoRename, { ok: true }>;

const openDocument = (fsPath: string) =>
    vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath.toLowerCase() === fsPath.toLowerCase());

const keyOf = (oldUri: vscode.Uri, newUri: vscode.Uri) => `${oldUri.fsPath}\0${newUri.fsPath}`;

function renameOf(trees: Trees, oldUri: vscode.Uri, newUri: vscode.Uri): Rename | undefined {
    if (oldUri.scheme !== 'file' || newUri.scheme !== 'file') {
        return undefined;
    }
    const at = trees.at(oldUri.fsPath);
    const to = at?.tree.pathOf(newUri.fsPath);
    return at && to !== undefined ? { tree: at.tree, from: spelled(at.tree, at.path), to } : undefined;
}

// a rename only in case may reach us with the new spelling on both sides: the tree keeps the old one
function spelled(tree: RepoTree, path: string): string {
    if (tree.has(path)) {
        return path;
    }
    const key = nameKey(path);
    const known = Object.keys(tree.contents()).find(p => nameKey(p) === key || nameKey(p).startsWith(`${key}/`));
    return known && nameKey(known.slice(0, path.length)) === key ? known.slice(0, path.length) : path;
}

const isProject = (rename: Rename) => /^[^/]+\/projects\/[^/]+$/.test(rename.from) && rename.tree.has(`${rename.from}/project.yaml`);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function projectApproved(rename: Rename, result: Done, explorer: boolean): Promise<boolean> {
    const paths = result.edits.reduce((n, e) => n + e.replacements.length, 0);
    const choice = await vscode.window.showWarningMessage(
        `Renaming the project ${basename(rename.from)} to ${basename(rename.to)} rewrites ${plural(paths, 'script path')} in ${plural(result.edits.length, 'file')}.`,
        {
            modal: true,
            detail: explorer
                ? 'Without the rewrite the project is still renamed, and every import into it breaks.'
                : 'Every import into the project names it by its handle, which changes with its name.',
        },
        'Rewrite',
    );
    return choice === 'Rewrite';
}

function positionAt(text: string, offset: number): vscode.Position {
    const before = text.slice(0, offset);
    const lineStart = before.lastIndexOf('\n') + 1;
    return new vscode.Position(before.split('\n').length - 1, offset - lineStart);
}

/**
 * Renames: the core's rewrite, returned from onWillRenameFiles so that the rename and its rewrite are one undoable edit;
 * `git mv` for a case-only rename; a workspace folder renamed in the explorer offered back.
 */
export function registerRenames(trees: Trees, renamed: () => void): vscode.Disposable {
    const warnings = vscode.languages.createDiagnosticCollection('flowtinus-rename');
    // a rename the Rename command already asked about
    const approved = new Set<string>();
    const workspaceRenames = new Map<string, Rename>();
    const pendingWarnings = new Map<string, { tree: RepoTree; result: Done }>();
    const caseOnly = new Map<string, Rename>();
    // the files the rewrite edited that had no unsaved change, at their path after the rename
    const toSave = new Map<string, string[]>();

    const willRename = async (event: vscode.FileWillRenameEvent): Promise<vscode.WorkspaceEdit> => {
        const edit = new vscode.WorkspaceEdit();
        for (const { oldUri, newUri } of event.files) {
            const rename = renameOf(trees, oldUri, newUri);
            if (!rename) {
                continue;
            }
            const key = keyOf(oldUri, newUri);
            if (nameKey(rename.from) === nameKey(rename.to)) {
                caseOnly.set(key, rename);
            }
            const result = repoRename(rename.tree.contents(), rename.from, rename.to);
            if (!result.ok) {
                if (result.error === WORKSPACE_RENAME_REFUSED) {
                    workspaceRenames.set(key, rename);
                }
                continue;
            }
            const asked = approved.delete(key);
            if (result.edits.length > 0 && isProject(rename) && !asked && !(await projectApproved(rename, result, true))) {
                continue;
            }
            const moved = new Map(result.moves.map(m => [m.from, m.to]));
            const clean: string[] = [];
            for (const { path, replacements } of result.edits) {
                const text = rename.tree.text(path) ?? '';
                const uri = vscode.Uri.file(rename.tree.fsPath(path));
                if (!openDocument(uri.fsPath)?.isDirty) {
                    clean.push(rename.tree.fsPath(moved.get(path) ?? path));
                }
                for (const r of replacements) {
                    edit.replace(uri, new vscode.Range(positionAt(text, r.start), positionAt(text, r.end)), r.text);
                }
            }
            toSave.set(key, clean);
            if (result.warnings.length > 0) {
                pendingWarnings.set(key, { tree: rename.tree, result });
            }
        }
        return edit;
    };

    const showWarnings = (tree: RepoTree, result: Done) => {
        const moved = new Map(result.moves.map(m => [m.from, m.to]));
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const issue of result.warnings) {
            const line = issueLine(issue, tree.text(issue.path));
            const diagnostic = new vscode.Diagnostic(
                new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
                issue.message,
                vscode.DiagnosticSeverity.Warning,
            );
            diagnostic.source = 'flowtinus rename';
            const fsPath = tree.fsPath(moved.get(issue.path) ?? issue.path);
            byFile.set(fsPath, [...(byFile.get(fsPath) ?? []), diagnostic]);
        }
        for (const [fsPath, diagnostics] of byFile) {
            warnings.set(vscode.Uri.file(fsPath), diagnostics);
        }
        void vscode.window
            .showWarningMessage(
                `The rename left ${plural(result.warnings.length, 'dynamic script path')} as they were: check them in Problems.`,
                'Show Problems',
            )
            .then(choice => choice && vscode.commands.executeCommand('workbench.actions.view.problems'));
    };

    const didRename = async (event: vscode.FileRenameEvent) => {
        warnings.clear();
        const workspaces: { newUri: vscode.Uri; rename: Rename }[] = [];
        for (const { oldUri, newUri } of event.files) {
            const key = keyOf(oldUri, newUri);
            const saved = toSave.get(key) ?? [];
            toSave.delete(key);
            if (vscode.workspace.getConfiguration('files').get('refactoring.autoSave', true)) {
                await Promise.all(saved.map(fsPath => openDocument(fsPath)?.save()));
            }
            const pending = pendingWarnings.get(key);
            pendingWarnings.delete(key);
            if (pending) {
                showWarnings(pending.tree, pending.result);
            }
            // git misses a rename only in case on a disk that ignores case
            const rename = caseOnly.get(key);
            caseOnly.delete(key);
            if (rename) {
                gitOutput(rename.tree.root, ['mv', '--', rename.from, rename.to]);
            }
            const workspace = workspaceRenames.get(key);
            workspaceRenames.delete(key);
            if (workspace) {
                workspaces.push({ newUri, rename: workspace });
            }
        }
        renamed();
        for (const { newUri, rename } of workspaces) {
            const choice = await vscode.window.showWarningMessage(
                `The workspace folder ${rename.from} was renamed to ${rename.to}.`,
                { modal: true, detail: WORKSPACE_RENAMED },
                'Rename it back',
            );
            if (choice === 'Rename it back') {
                await vscode.workspace.fs.rename(newUri, vscode.Uri.file(rename.tree.fsPath(rename.from)));
                renamed();
            }
        }
    };

    const command = vscode.commands.registerCommand('flowtinus.rename', async (uri?: vscode.Uri) => {
        const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
        const at = target?.scheme === 'file' ? trees.at(target.fsPath) : undefined;
        if (!target || !at) {
            return;
        }
        const name = basename(target.fsPath);
        const stem = name.indexOf('.') > 0 ? name.indexOf('.') : name.length;
        const newName = await vscode.window.showInputBox({
            prompt: `Rename ${at.path}`,
            value: name,
            valueSelection: [0, stem],
            validateInput: value => (value.trim() === '' || /[\\/]/.test(value) ? 'A name, without / or \\.' : undefined),
        });
        if (newName === undefined || newName === name) {
            return;
        }
        const newUri = vscode.Uri.file(`${dirname(target.fsPath)}/${newName}`);
        const rename: Rename = { tree: at.tree, from: at.path, to: at.tree.pathOf(newUri.fsPath)! };
        const result = repoRename(at.tree.contents(), rename.from, rename.to);
        if (!result.ok) {
            await vscode.window.showErrorMessage(result.error, { modal: true });
            return;
        }
        if (result.edits.length > 0 && isProject(rename)) {
            if (!(await projectApproved(rename, result, false))) {
                return;
            }
            approved.add(keyOf(target, newUri));
        }
        const edit = new vscode.WorkspaceEdit();
        edit.renameFile(target, newUri);
        await vscode.workspace.applyEdit(edit);
    });

    return vscode.Disposable.from(
        warnings,
        command,
        vscode.workspace.onWillRenameFiles(event => event.waitUntil(willRename(event))),
        vscode.workspace.onDidRenameFiles(event => void didRename(event)),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event.contentChanges.length > 0) {
                warnings.delete(event.document.uri);
            }
        }),
    );
}
