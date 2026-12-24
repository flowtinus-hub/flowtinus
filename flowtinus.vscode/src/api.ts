import { handleOf, LOCAL_ENVIRONMENT, projectFromYaml, repoPath, scriptExports, scriptImport } from '@flowtinus/core';
import type { RepoTree } from './tree';

export type Answer = { status: number; body: unknown };

export const ok = (body: unknown): Answer => ({ status: 200, body });

export const refused = (status: number, code: string, message: string): Answer => ({ status, body: { error: { code, message } } });

export const notFound = (what: string) => refused(404, 'not-found', `${what} is not in the tree.`);

export const ADMIN = { id: '00000000-0000-4000-8000-000000000002', name: 'Dev', email: 'dev@example.com', handle: 'dev' };

const EPOCH = new Date(0).toISOString();

const folderId = (folders: string[]) => (folders.length ? folders.join('/') : null);

export const projectIdOf = (tree: RepoTree, workspace: string, project: string) => tree.projectId(workspace, project) ?? project;

function projectFolder(tree: RepoTree, workspace: string, id: string): string | undefined {
    return tree
        .filesOf(workspace)
        .flatMap(file => (file.entry.kind === 'project' ? [file.entry.project] : []))
        .find(project => projectIdOf(tree, workspace, project) === id);
}

export const flowDto = (flow: { id: string; projectId: string; folders: string[]; name: string }) => ({
    id: flow.id,
    projectId: flow.projectId,
    folderId: folderId(flow.folders),
    name: flow.name,
    workerTag: '',
    createdAt: EPOCH,
    updatedAt: EPOCH,
    updatedBy: null,
    archivedAt: null,
});

function projectDto(tree: RepoTree, workspace: string, project: string) {
    const read = projectFromYaml(tree.text(repoPath.project(workspace, project)) ?? '');
    return {
        id: projectIdOf(tree, workspace, project),
        name: project,
        handle: handleOf(project),
        description: read.ok ? read.value.description : '',
        icon: read.ok ? (read.value.icon ?? '') : '',
        color: read.ok ? (read.value.color ?? '') : '',
        createdAt: EPOCH,
        archivedAt: null,
    };
}

function contents(tree: RepoTree, workspace: string, project: string) {
    const folders = new Map<string, string[]>();
    const flows = [];
    for (const { entry, id } of tree.filesOf(workspace)) {
        if ((entry.kind !== 'flow' && entry.kind !== 'folder') || entry.project !== project) {
            continue;
        }
        entry.folders.forEach((_, i) => folders.set(entry.folders.slice(0, i + 1).join('/'), entry.folders.slice(0, i + 1)));
        if (entry.kind === 'flow' && id !== undefined) {
            flows.push(flowDto({ id, projectId: projectIdOf(tree, workspace, project), folders: entry.folders, name: entry.name }));
        }
    }
    return {
        folders: [...folders.values()].map(path => ({
            id: folderId(path),
            projectId: projectIdOf(tree, workspace, project),
            parentId: folderId(path.slice(0, -1)),
            name: path[path.length - 1],
            createdAt: EPOCH,
            archivedAt: null,
        })),
        flows,
    };
}

function scripts(tree: RepoTree, workspace: string) {
    const projects = new Map<string, { id: string; name: string; handle: string; scripts: unknown[] }>();
    for (const { entry, text } of tree.filesOf(workspace)) {
        if (entry.kind !== 'project' && entry.kind !== 'script') {
            continue;
        }
        const project = projects.get(entry.project) ?? {
            id: projectIdOf(tree, workspace, entry.project),
            name: entry.project,
            handle: handleOf(entry.project),
            scripts: [],
        };
        projects.set(entry.project, project);
        if (entry.kind === 'script') {
            project.scripts.push({
                path: entry.path,
                importPath: scriptImport(workspace, project.handle, entry.path),
                exports: scriptExports(text),
            });
        }
    }
    return { projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

// the webview never saves nor commits a script (openScript opens it in VS Code)
const NEVER_SAVED = 0;
const NOT_IN_GIT = { changed: false, conflict: false };

function projectScripts(tree: RepoTree, workspace: string, project: string) {
    const handle = handleOf(project);
    const scripts = [];
    const folders = new Set<string>();
    const above = (path: string) => path.split('/').forEach((_, i, parts) => i > 0 && folders.add(parts.slice(0, i).join('/')));
    for (const { entry, text } of tree.filesOf(workspace)) {
        if ((entry.kind !== 'script' && entry.kind !== 'scriptFolder') || entry.project !== project) {
            continue;
        }
        above(entry.path);
        if (entry.kind === 'scriptFolder') {
            folders.add(entry.path);
        } else {
            scripts.push({
                path: entry.path,
                importPath: scriptImport(workspace, handle, entry.path),
                exports: scriptExports(text),
                ...NOT_IN_GIT,
            });
        }
    }
    return { scripts, folders: [...folders].sort() };
}

function scriptContent(tree: RepoTree, workspace: string, project: string, path: string): Answer {
    const content = path ? tree.text(repoPath.script(workspace, project, path)) : undefined;
    return content === undefined ? notFound(`The script ${path}`) : ok({ content, revision: NEVER_SAVED });
}

export function treeAnswer(tree: RepoTree, method: string, path: string): Answer | undefined {
    const [route = '', query = ''] = path.split('?');
    const parts = route.split('/').filter(Boolean).map(decodeURIComponent);
    if (method !== 'GET') {
        return undefined;
    }
    if (route === '/health') {
        return ok({ ok: true, environment: LOCAL_ENVIRONMENT });
    }
    if (route === '/me') {
        const workspaces = tree.workspaces().map(handle => ({ workspaceId: handle, handle, name: handle, role: 'admin' }));
        return ok({ ...ADMIN, isAdmin: true, photoVersion: null, workspaces });
    }
    const [w, workspace, ...rest] = parts;
    if (w !== 'w' || workspace === undefined || !tree.workspaces().includes(workspace)) {
        return undefined;
    }
    const [area, id, subresource, ...deeper] = rest;
    if (area === 'flows' && id !== undefined && subresource === undefined) {
        const flow = tree.find(workspace, id);
        return flow?.kind === 'flow'
            ? ok(flowDto({ ...flow, projectId: projectIdOf(tree, workspace, flow.project) }))
            : notFound(`The flow ${id}`);
    }
    if (area === 'projects' && id === undefined) {
        const items = new URLSearchParams(query).get('status') === 'archived' ? [] : projectsOf(tree, workspace);
        return ok({ items });
    }
    if (area === 'projects' && id !== undefined && deeper.length === 0 && (subresource === undefined || subresource === 'contents')) {
        const project = projectFolder(tree, workspace, id);
        if (project === undefined) {
            return notFound(`The project ${id}`);
        }
        return ok(subresource === undefined ? projectDto(tree, workspace, project) : contents(tree, workspace, project));
    }
    if (area === 'projects' && id !== undefined && subresource === 'scripts' && deeper.length <= 1) {
        const project = projectFolder(tree, workspace, id);
        if (project === undefined) {
            return notFound(`The project ${id}`);
        }
        if (deeper.length === 0) {
            return ok(projectScripts(tree, workspace, project));
        }
        if (deeper[0] === 'content') {
            return scriptContent(tree, workspace, project, new URLSearchParams(query).get('path') ?? '');
        }
    }
    if (area === 'connections' && id === undefined) {
        const items = tree
            .named(workspace)
            .flatMap(n =>
                n.kind === 'connection'
                    ? [{ id: n.id, name: n.name, type: n.type, config: {}, createdAt: EPOCH, updatedAt: EPOCH, updatedBy: null }]
                    : [],
            );
        return ok({ items });
    }
    if (area === 'scripts' && id === undefined) {
        return ok(scripts(tree, workspace));
    }
    return undefined;
}

function projectsOf(tree: RepoTree, workspace: string) {
    return tree
        .filesOf(workspace)
        .flatMap(file => (file.entry.kind === 'project' ? [projectDto(tree, workspace, file.entry.project)] : []));
}
