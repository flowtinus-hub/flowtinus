import { isAbsolute, join, relative } from 'node:path';
import { parse } from 'yaml';
import { connectionFromYaml, repoEntry, treeIndex, type RepoEntry, type TreeIndex, type TreeIssue } from '@flowtinus/core';
import { readRepository, slashed } from '@flowtinus/core/disk';

/** a file of the tree, with the id its text gives (a flow, a project, a connection) */
export type TreeFile = { path: string; entry: RepoEntry; text: string; id?: string };

/** what an id names in a workspace */
export type Named =
    | { kind: 'flow'; id: string; name: string; path: string; project: string; folders: string[] }
    | { kind: 'project'; id: string; name: string; path: string }
    | { kind: 'connection'; id: string; name: string; path: string; type: string };

const unique = (issues: TreeIssue[]) => [...new Map(issues.map(i => [`${i.path}\0${i.line}\0${i.message}`, i])).values()];

/**
 * A clone's tree as the extension sees it: the disk, with the open documents' text over it. One index per workspace
 * (the core's treeIndex) validates it as it changes; the lookups (the names behind ids) read the same files.
 */
export class RepoTree {
    root: string;
    private files = new Map<string, string>();
    private ids = new Map<string, { text: string; id?: string }>();
    private indexes = new Map<string, TreeIndex>();

    constructor(folder: string) {
        this.root = folder;
        this.read(folder);
    }

    /** the tree read again from the disk (a checkout, a pull, a merge); `over`: the open documents' text */
    rebuild(over: Map<string, string> = new Map()): void {
        this.read(this.root);
        for (const [path, text] of over) {
            this.files.set(path, text);
        }
        this.reindex();
    }

    private read(folder: string) {
        const repository = readRepository(folder);
        this.root = repository.root;
        this.files = new Map(Object.entries(repository.files));
        this.reindex();
    }

    private reindex() {
        const files = Object.fromEntries(this.files);
        this.indexes = new Map(this.workspaces().map(workspace => [workspace, treeIndex({ workspace, files })]));
    }

    /** the path of a file inside the tree (slashed, from its root), or none */
    pathOf(fsPath: string): string | undefined {
        const path = relative(this.root, fsPath);
        return path === '' || path.startsWith('..') || isAbsolute(path) ? undefined : slashed(path);
    }

    fsPath = (path: string) => join(this.root, ...path.split('/'));

    workspaces(): string[] {
        return [...this.files.keys()].flatMap(path => {
            const entry = repoEntry(path);
            return entry.kind === 'workspace' ? [entry.workspace] : [];
        });
    }

    text = (path: string) => this.files.get(path);

    contents = (): Record<string, string> => Object.fromEntries(this.files);

    has = (path: string) => this.files.has(path);

    /** a file added or changed (a new workspace indexes the tree again) */
    set(path: string, text: string): void {
        const known = this.files.has(path);
        this.files.set(path, text);
        if (!known && repoEntry(path).kind === 'workspace') {
            this.reindex();
            return;
        }
        this.indexes.forEach(index => index.change(path, text));
    }

    remove(path: string): void {
        if (!this.files.delete(path)) {
            return;
        }
        if (repoEntry(path).kind === 'workspace') {
            this.reindex();
            return;
        }
        this.indexes.forEach(index => index.remove(path));
    }

    issues(): { errors: TreeIssue[]; warnings: TreeIssue[] } {
        const results = [...this.indexes.values()].map(index => index.issues());
        return { errors: unique(results.flatMap(r => r.errors)), warnings: unique(results.flatMap(r => r.warnings)) };
    }

    private idOf(path: string, text: string): string | undefined {
        const cached = this.ids.get(path);
        if (cached?.text === text) {
            return cached.id;
        }
        let id: string | undefined;
        try {
            const data: unknown = parse(text);
            const value = data && typeof data === 'object' ? (data as Record<string, unknown>).id : undefined;
            id = typeof value === 'string' && value !== '' ? value : undefined;
        } catch {
            id = undefined;
        }
        this.ids.set(path, { text, id });
        return id;
    }

    /** the workspace's files, in path order */
    filesOf(workspace: string): TreeFile[] {
        return [...this.files]
            .filter(([path]) => path.startsWith(`${workspace}/`))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([path, text]) => {
                const entry = repoEntry(path);
                const withId = entry.kind === 'flow' || entry.kind === 'project' || entry.kind === 'connection';
                return { path, entry, text, ...(withId ? { id: this.idOf(path, text) } : {}) };
            });
    }

    /** the flows, projects and connections of the workspace that have an id */
    named(workspace: string): Named[] {
        return this.filesOf(workspace).flatMap((file): Named[] => {
            const { entry, id, path } = file;
            if (id === undefined) {
                return [];
            }
            if (entry.kind === 'flow') {
                return [{ kind: 'flow', id, name: entry.name, path, project: entry.project, folders: entry.folders }];
            }
            if (entry.kind === 'project') {
                return [{ kind: 'project', id, name: entry.project, path }];
            }
            if (entry.kind === 'connection') {
                const read = connectionFromYaml(file.text);
                return [{ kind: 'connection', id, name: entry.name, path, type: read.ok ? read.value.type : '' }];
            }
            return [];
        });
    }

    /** the first file of the workspace with that id (the index says when two have it) */
    find(workspace: string, id: string): Named | undefined {
        return this.named(workspace).find(n => n.id === id);
    }

    /** a project's id, from its project.yaml */
    projectId(workspace: string, project: string): string | undefined {
        const path = `${workspace}/projects/${project}/project.yaml`;
        const text = this.files.get(path);
        return text === undefined ? undefined : this.idOf(path, text);
    }
}

/** the trees of the VS Code workspace's folders: a file is in the one whose root holds it */
export class Trees {
    private trees: RepoTree[] = [];

    constructor(folders: string[]) {
        this.reset(folders);
    }

    reset(folders: string[]) {
        const trees: RepoTree[] = [];
        for (const folder of folders) {
            const tree = new RepoTree(folder);
            if (!trees.some(t => t.root === tree.root)) {
                trees.push(tree);
            }
        }
        this.trees = trees;
    }

    all = () => this.trees;

    /** the tree a file is in, and its path there */
    at(fsPath: string): { tree: RepoTree; path: string } | undefined {
        for (const tree of this.trees) {
            const path = tree.pathOf(fsPath);
            if (path !== undefined) {
                return { tree, path };
            }
        }
        return undefined;
    }
}
