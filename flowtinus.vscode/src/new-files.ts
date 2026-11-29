import { statSync } from 'node:fs';
import * as vscode from 'vscode';
import { CONNECTION_TYPES, newRepoFile, newRepoFiles, type NewKind, type NewRequest } from '@flowtinus/core';
import type { RepoTree, Trees } from './tree';

/** where the explorer was clicked, as far as the repo format reads it */
type Place = { tree: RepoTree; workspace?: string; project?: string; area?: 'flows' | 'scripts'; folders: string[] };

const isFolder = (fsPath: string) => {
    try {
        return statSync(fsPath).isDirectory();
    } catch {
        return false;
    }
};

function placeOf(trees: Trees, uri: vscode.Uri | undefined): Place | undefined {
    const fsPath = uri?.scheme === 'file' ? uri.fsPath : vscode.window.activeTextEditor?.document.uri.fsPath;
    if (fsPath === undefined) {
        return undefined;
    }
    const tree = trees.all().find(t => t.pathOf(fsPath) !== undefined || t.fsPath('').toLowerCase() === fsPath.toLowerCase());
    if (!tree) {
        return undefined;
    }
    const path = tree.pathOf(fsPath) ?? '';
    const parts = (isFolder(fsPath) ? path : path.split('/').slice(0, -1).join('/')).split('/').filter(Boolean);
    const [workspace, area, project, section, ...folders] = parts;
    if (workspace === undefined || !tree.workspaces().includes(workspace)) {
        return { tree, folders: [] };
    }
    if (area !== 'projects' || project === undefined) {
        return { tree, workspace, folders: [] };
    }
    return section === 'flows' || section === 'scripts'
        ? { tree, workspace, project, area: section, folders }
        : { tree, workspace, project, folders: [] };
}

const pick = async (items: string[], placeHolder: string) =>
    items.length === 1 ? items[0] : vscode.window.showQuickPick(items, { placeHolder, ignoreFocusOut: true });

async function treeOf(trees: Trees, place: Place | undefined): Promise<RepoTree | undefined> {
    if (place) {
        return place.tree;
    }
    const all = trees.all();
    if (all.length === 0) {
        void vscode.window.showWarningMessage('No folder of this window is a flows repository.');
        return undefined;
    }
    const root = await pick(
        all.map(t => t.root),
        'The repository',
    );
    return all.find(t => t.root === root);
}

async function workspaceOf(tree: RepoTree, place: Place | undefined): Promise<string | undefined> {
    if (place?.workspace) {
        return place.workspace;
    }
    const workspaces = tree.workspaces().sort((a, b) => a.localeCompare(b));
    if (workspaces.length === 0) {
        void vscode.window.showWarningMessage('The repository has no workspace yet: make one with New workspace.');
        return undefined;
    }
    return pick(workspaces, 'The workspace');
}

async function projectOf(tree: RepoTree, workspace: string, place: Place | undefined): Promise<string | undefined> {
    if (place?.workspace === workspace && place.project) {
        return place.project;
    }
    const projects = [
        ...new Set(tree.filesOf(workspace).flatMap(file => (file.entry.kind === 'project' ? [file.entry.project] : []))),
    ].sort((a, b) => a.localeCompare(b));
    if (projects.length === 0) {
        void vscode.window.showWarningMessage(`The workspace ${workspace} has no project yet: make one with New project.`);
        return undefined;
    }
    return pick(projects, 'The project');
}

const TITLES: Record<NewKind, string> = {
    workspace: 'New workspace',
    project: 'New project',
    flow: 'New flow',
    folder: 'New folder',
    script: 'New script',
    connection: 'New connection',
};

/** the request for a name, at the place it is made */
async function requestOf(trees: Trees, kind: NewKind, uri: vscode.Uri | undefined) {
    const place = placeOf(trees, uri);
    const tree = await treeOf(trees, place);
    if (!tree) {
        return undefined;
    }
    if (kind === 'workspace') {
        return { tree, at: (name: string): NewRequest => ({ kind, path: name }) };
    }
    const workspace = await workspaceOf(tree, place);
    if (!workspace) {
        return undefined;
    }
    if (kind === 'connection') {
        const type = await vscode.window.showQuickPick(
            CONNECTION_TYPES.map(t => t.type),
            { placeHolder: 'The connection type', ignoreFocusOut: true },
        );
        const known = CONNECTION_TYPES.find(t => t.type === type);
        return (
            known && { tree, at: (name: string): NewRequest => ({ kind, path: `${workspace}/connections/${name}.yaml`, type: known.type }) }
        );
    }
    if (kind === 'project') {
        return { tree, at: (name: string): NewRequest => ({ kind, path: `${workspace}/projects/${name}` }) };
    }
    const project = await projectOf(tree, workspace, place);
    if (!project) {
        return undefined;
    }
    const same = place?.workspace === workspace && place.project === project;
    const area =
        kind === 'flow'
            ? 'flows'
            : kind === 'script'
              ? 'scripts'
              : (same && place.area) || (await pick(['flows', 'scripts'], 'A folder of'));
    if (!area) {
        return undefined;
    }
    const folders = same && place.area === area ? place.folders : [];
    const under = (name: string) => [`${workspace}/projects/${project}/${area}`, ...folders, name].join('/');
    const suffix = kind === 'flow' ? '.flow.yaml' : kind === 'script' ? '.ts' : '';
    return { tree, at: (name: string): NewRequest => ({ kind, path: `${under(name)}${suffix}` }) as NewRequest };
}

/** a new file through the core's newRepoFiles: in the canonical form, with a fresh id where the format has one */
async function make(trees: Trees, kind: NewKind, uri: vscode.Uri | undefined): Promise<void> {
    const request = await requestOf(trees, kind, uri);
    if (!request) {
        return;
    }
    const { tree, at } = request;
    let value = '';
    for (;;) {
        const name = await vscode.window.showInputBox({
            title: TITLES[kind],
            prompt: `Its name${kind === 'script' || kind === 'flow' || kind === 'folder' ? ' (a / makes folders)' : ''}`,
            value,
            ignoreFocusOut: true,
            validateInput: text => (text.trim() === '' ? 'A name, please.' : undefined),
        });
        if (name === undefined) {
            return;
        }
        value = name;
        const asked = at(name.trim());
        const result = newRepoFiles(asked, tree.contents());
        if (!result.ok) {
            const file = newRepoFile(asked);
            const why =
                result.reason === 'there'
                    ? `${file} is already there.`
                    : result.reason === 'misplaced'
                      ? `${file} is not where a ${kind} lives: ${result.where}.`
                      : result.issues.map(issue => issue.message).join(' ');
            void vscode.window.showErrorMessage(why);
            continue;
        }
        const edit = new vscode.WorkspaceEdit();
        const encoder = new TextEncoder();
        for (const [path, text] of Object.entries(result.files)) {
            edit.createFile(vscode.Uri.file(tree.fsPath(path)), { contents: encoder.encode(text) });
        }
        if (!(await vscode.workspace.applyEdit(edit))) {
            void vscode.window.showErrorMessage(`VS Code did not create ${newRepoFile(asked)}.`);
            return;
        }
        await opened(tree, kind, newRepoFile(asked));
        return;
    }
}

async function opened(tree: RepoTree, kind: NewKind, path: string) {
    const uri = vscode.Uri.file(tree.fsPath(path));
    if (kind === 'flow') {
        await vscode.commands.executeCommand('vscode.open', uri);
    } else if (kind === 'folder') {
        await vscode.commands.executeCommand('revealInExplorer', uri);
    } else {
        await vscode.window.showTextDocument(uri, { preview: false });
    }
}

export const NEW_COMMANDS: Record<NewKind, string> = {
    workspace: 'flowtinus.newWorkspace',
    project: 'flowtinus.newProject',
    flow: 'flowtinus.newFlow',
    folder: 'flowtinus.newFolder',
    script: 'flowtinus.newScript',
    connection: 'flowtinus.newConnection',
};

/** the explorer's New commands, one per kind the repo format has */
export function registerNewCommands(trees: Trees): vscode.Disposable {
    return vscode.Disposable.from(
        ...(Object.entries(NEW_COMMANDS) as [NewKind, string][]).map(([kind, command]) =>
            vscode.commands.registerCommand(command, (uri?: vscode.Uri) => make(trees, kind, uri instanceof vscode.Uri ? uri : undefined)),
        ),
    );
}
