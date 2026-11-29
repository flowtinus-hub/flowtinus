import { handleOf, LOCAL_ENVIRONMENT, projectFromYaml, scriptExports, scriptImport } from '@flowtinus/core';
import type { RepoTree } from './tree';

/*
 * The /api calls the page makes that the tree answers (the rest of the tree: the flow's metadata, projects and their
 * contents, connections, scripts), and the local host's own (/health, /me). The open flow's draft is its document's
 * (flow-editor.ts); Run, the runs, the Calls list and the pins are the local server's.
 */

export type Answer = { status: number; body: unknown };

export const ok = (body: unknown): Answer => ({ status: 200, body });

export const refused = (status: number, code: string, message: string): Answer => ({ status, body: { error: { code, message } } });

export const notFound = (what: string) => refused(404, 'not-found', `${what} is not in the tree.`);

// the local server's seeded admin (flowtinus.server/shared/database/seed-dev.ts), as the web editor's mock user
export const ADMIN = { id: '00000000-0000-4000-8000-000000000002', name: 'Dev', email: 'dev@example.com', handle: 'dev' };

// files have no dates the page needs: the same one for all
const EPOCH = new Date(0).toISOString();

/** a folder of a project's flows: its path under flows/ is its id */
const folderId = (folders: string[]) => (folders.length ? folders.join('/') : null);

/** a project's id is in its project.yaml; one without stands for itself by its folder's name */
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
    const read = projectFromYaml(tree.text(`${workspace}/projects/${project}/project.yaml`) ?? '');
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

/** what the tree answers, or undefined for a path it does not */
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
        return ok({ ...ADMIN, isAdmin: true, workspaces });
    }
    const [w, workspace, ...rest] = parts;
    if (w !== 'w' || workspace === undefined || !tree.workspaces().includes(workspace)) {
        return undefined;
    }
    const [area, id, more, ...after] = rest;
    if (area === 'flows' && id !== undefined && more === undefined) {
        const flow = tree.find(workspace, id);
        return flow?.kind === 'flow'
            ? ok(flowDto({ ...flow, projectId: projectIdOf(tree, workspace, flow.project) }))
            : notFound(`The flow ${id}`);
    }
    if (area === 'projects' && id === undefined) {
        // the active ones; a tree has no archived project
        const items = new URLSearchParams(query).get('status') === 'archived' ? [] : projectsOf(tree, workspace);
        return ok({ items });
    }
    if (area === 'projects' && id !== undefined && after.length === 0 && (more === undefined || more === 'contents')) {
        const project = projectFolder(tree, workspace, id);
        if (project === undefined) {
            return notFound(`The project ${id}`);
        }
        return ok(more === undefined ? projectDto(tree, workspace, project) : contents(tree, workspace, project));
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
