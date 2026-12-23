import { useEffect } from 'react';
import { insideScriptFolder, normalizeScriptPath, pathCaseClash, scriptContentIssue, scriptExports, scriptPathIssue, type ScriptExport } from '@flowtinus/core';
import { currentSession, watchSession } from '@/auth/session';
import { watchUnsentEdits } from '@/auth/unsent-edits';
import { api, API_WRITE_DONE, type ApiResult } from '@/lib/api';
import { CHANGES_CHANGED } from '@/data/git/git-api';
import { keyedStore } from '@/lib/keyed-store';
import type { Revision } from '@/data/revision';
import { onScriptsChangedOutside, oneAtATime, sameJson } from '@/data/scripts/scripts-outside';

/*
 * A project's scripts from the server (/projects/:id/scripts), kept for every editor of the page: the Scripts tab, and
 * Monaco (a TypeScript component imports them). The list has no code, only what each script exports (what auto-import
 * offers); a script's code is loaded when it is opened, or when the code open imports it. Typing changes it here at
 * once; it is saved a second after the last key (or at Ctrl+S) with the revision it was read at, as the flow drafts: a
 * save from elsewhere in between is a conflict. Rules (paths, 1 MB) come from the core.
 */

/**
 * a script in the list: its path (folders and name, no .ts) and the names it exports; with git on, whether it changed
 * since it was committed, and the commit it conflicts with
 */
export type ScriptEntry = { path: string; importPath: string; exports: ScriptExport[]; changed?: boolean; conflict?: string };

/** a script's code as loaded (and typed since), and the revision it was read at */
export type ScriptContent = { code: string; revision: Revision };

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';

/** a project's scripts as the page has them */
export type ProjectScripts = {
    status: 'loading' | 'ready' | 'error';
    error?: string;
    scripts: ScriptEntry[];
    folders: string[];
    /** the code of the scripts loaded so far, by path */
    contents: Record<string, ScriptContent>;
    save: SaveState;
    /** why the last save failed (too large...) */
    saveError?: string;
};

const EMPTY: ProjectScripts = { status: 'loading', scripts: [], folders: [], contents: {}, save: 'saved' };
/** a second after the last key */
const SAVE_DELAY_MS = 1000;

let contentsSnapshot = new Map<string, Record<string, ScriptContent>>();
const store = keyedStore(EMPTY, projects => {
    contentsSnapshot = new Map([...projects].map(([id, project]) => [id, project.contents]));
});
const loading = new Map<string, Promise<void>>();
const contentLoads = new Map<string, Promise<void>>();
/** per project and path: the save waiting for its moment */
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, Promise<void>>();
/** typed and not saved yet, a refused save included */
const edited = new Set<string>();
const key = (projectId: string, path: string) => `${projectId}\n${path}`;
const partsOf = (k: string) => ({ projectId: k.slice(0, k.indexOf('\n')), path: k.slice(k.indexOf('\n') + 1) });

watchUnsentEdits(() => edited.size > 0);
watchSession(() => {
    if (currentSession().status === 'active') {
        new Set([...edited].map(k => partsOf(k).projectId)).forEach(projectId => void retryRefusedSaves(projectId));
    }
});
const ofProject = (projectId: string) => (k: string) => k.startsWith(key(projectId, ''));
const atOrUnder = (projectId: string, path: string) => (k: string) =>
    k === key(projectId, path) || k.startsWith(`${key(projectId, path)}/`);

const forgetEdited = (match: (k: string) => boolean) => [...edited].filter(match).forEach(k => edited.delete(k));

function cancelSaves(match: (k: string) => boolean) {
    for (const k of [...pending.keys()].filter(match)) {
        clearTimeout(pending.get(k));
        pending.delete(k);
    }
}

const set = store.set;

/** the project's scripts as they are now */
export const projectScripts = store.get;

export const loadedProjects = store.keys;

export const loadedContents = () => contentsSnapshot;

/** follows the project's scripts from outside React (Monaco): the listener runs at each change */
export const watchScripts = store.subscribe;

type ListDto = { scripts: ScriptEntry[]; folders: string[] };

const entryOf = (s: ScriptEntry): ScriptEntry => ({
    path: s.path,
    importPath: s.importPath,
    exports: s.exports,
    changed: s.changed,
    conflict: s.conflict,
});

/** reads the project's list of scripts from the server again (the code loaded stays, unless its script is gone) */
export function reloadScripts(projectId: string): Promise<void> {
    const load = api<ListDto>(`/projects/${projectId}/scripts`).then(result => {
        if (!result.ok) {
            set(projectId, { status: 'error', error: result.error.message });
            return;
        }

        const paths = new Set(result.value.scripts.map(s => s.path));
        const contents = Object.fromEntries(Object.entries(projectScripts(projectId).contents).filter(([path]) => paths.has(path)));
        forgetEdited(k => ofProject(projectId)(k) && !paths.has(k.slice(projectId.length + 1)));
        set(projectId, {
            status: 'ready',
            error: undefined,
            scripts: result.value.scripts.map(entryOf),
            folders: result.value.folders,
            contents,
        });
    });
    loading.set(projectId, load);
    return load;
}

/** the project's scripts, kept up to date (loaded when first asked) */
export function useProjectScripts(projectId: string): ProjectScripts {
    useEffect(() => {
        if (projectId && !loading.has(projectId)) {
            void reloadScripts(projectId);
        }
    }, [projectId]);
    useEffect(() => {
        if (!projectId) {
            return;
        }
        const list = () => void reloadScripts(projectId);
        const all = () => void flushScripts(projectId).then(() => reloadAll(projectId));
        window.addEventListener(API_WRITE_DONE, list);
        window.addEventListener(CHANGES_CHANGED, all);
        return () => {
            window.removeEventListener(API_WRITE_DONE, list);
            window.removeEventListener(CHANGES_CHANGED, all);
        };
    }, [projectId]);
    return store.use(projectId);
}

/** loads a script's code (once; again with `fresh`) */
export function loadScriptContent(projectId: string, path: string, fresh = false): Promise<void> {
    const k = key(projectId, path);
    if (!fresh && (projectScripts(projectId).contents[path] || contentLoads.has(k))) {
        return contentLoads.get(k) ?? Promise.resolve();
    }

    const load = api<{ content: string; revision: Revision }>(
        `/projects/${projectId}/scripts/content?path=${encodeURIComponent(path)}`,
    ).then(result => {
        contentLoads.delete(k);
        if (result.ok) {
            set(projectId, {
                contents: {
                    ...projectScripts(projectId).contents,
                    [path]: { code: result.value.content, revision: result.value.revision },
                },
            });
        }
    });
    contentLoads.set(k, load);
    return load;
}

/** a script's code, loaded when first asked (undefined meanwhile) */
export function useScriptContent(projectId: string, path: string | null): ScriptContent | undefined {
    const project = useProjectScripts(projectId);
    useEffect(() => {
        if (path && project.status === 'ready' && project.scripts.some(s => s.path === path)) {
            void loadScriptContent(projectId, path);
        }
    }, [projectId, path, project.status, project.scripts]);
    return path ? project.contents[path] : undefined;
}

/** every folder of the project (the server answers them all: above a script, above an empty folder, the empty ones) */
export const scriptFolders = (project: ProjectScripts): string[] => project.folders;

/** what makes a new path impossible, as far as this page knows (the server checks again) */
export function newPathIssue(projectId: string, text: string, from?: string): string | null {
    const path = normalizeScriptPath(text);
    const issue = scriptPathIssue(path);
    if (issue) {
        return issue;
    }

    const project = projectScripts(projectId);
    if (project.scripts.some(s => s.path === path)) {
        return 'A script with this path already exists.';
    }

    if (project.folders.includes(path)) {
        return 'A folder with this path already exists.';
    }

    if (project.scripts.some(s => path.startsWith(`${s.path}/`))) {
        return 'A script cannot hold other scripts: pick another folder.';
    }

    const others = [...project.scripts.map(s => s.path), ...project.folders].filter(
        other => from === undefined || !insideScriptFolder(other, from),
    );
    const clash = pathCaseClash(path, others);
    return clash ? `${clash}: a disk that ignores case holds only one.` : null;
}

const errorOf = (result: ApiResult<unknown>) =>
    result.ok ? null : (result.error.fields?.path ?? result.error.fields?.content ?? result.error.message);

/** a new script (an example inside) or folder; null when created, or why not */
export async function createScriptPath(projectId: string, text: string, kind: 'script' | 'folder'): Promise<string | null> {
    const result = await api<{ path: string }>(`/projects/${projectId}/scripts`, {
        method: 'POST',
        body: { path: normalizeScriptPath(text), kind },
    });
    await reloadScripts(projectId);
    return errorOf(result);
}

/** one save of a script at a time: two under way carry the same revision, and the second is a conflict with the first */
function saveNow(projectId: string, path: string): Promise<void> {
    const k = key(projectId, path);
    cancelSaves(other => other === k);
    const save = (saving.get(k) ?? Promise.resolve())
        .then(() => sendScript(projectId, path))
        .finally(() => {
            if (saving.get(k) === save) {
                saving.delete(k);
            }
        });
    saving.set(k, save);
    return save;
}

async function sendScript(projectId: string, path: string) {
    const content = projectScripts(projectId).contents[path];
    if (!content || !edited.has(key(projectId, path))) {
        return;
    }

    set(projectId, { save: 'saving', saveError: undefined });
    const result = await api<{ revision: Revision }>(`/projects/${projectId}/scripts/content`, {
        method: 'PUT',
        body: { path, content: content.code, revision: content.revision },
    });
    if (!result.ok) {
        set(projectId, { save: result.error.code === 'conflict' ? 'conflict' : 'error', saveError: errorOf(result) ?? undefined });
        return;
    }

    const now = projectScripts(projectId);
    const latest = now.contents[path];
    // typed again while it saved: that change waits for its own save
    const changedSince = latest && latest.code !== content.code;
    if (!changedSince) {
        edited.delete(key(projectId, path));
    }
    set(projectId, {
        contents: latest ? { ...now.contents, [path]: { ...latest, revision: result.value.revision } } : now.contents,
        // what it exports follows the code saved (auto-import offers it)
        scripts: now.scripts.map(s =>
            s.path === path ? { ...s, exports: scriptExports(content.code), ...(s.changed === undefined ? {} : { changed: true }) } : s,
        ),
        save: changedSince || pending.size > 0 ? 'unsaved' : 'saved',
    });
}

async function retryRefusedSaves(projectId: string) {
    if (projectScripts(projectId).save !== 'error') {
        return;
    }
    for (const { path } of [...edited].filter(ofProject(projectId)).map(partsOf)) {
        if (scriptContentIssue(projectScripts(projectId).contents[path]?.code ?? '')) {
            continue;
        }
        await saveNow(projectId, path);
        // one refused again: the ones after it must not make the project look saved
        if (edited.has(key(projectId, path))) {
            return;
        }
    }
}

/** a script's code as typed: kept here at once, saved a second after the last key (not when larger than 1 MB) */
export function saveScript(projectId: string, path: string, code: string) {
    const project = projectScripts(projectId);
    const content = project.contents[path];
    if (!content || content.code === code) {
        return;
    }

    set(projectId, { contents: { ...project.contents, [path]: { ...content, code } }, save: 'unsaved', saveError: undefined });
    edited.add(key(projectId, path));
    clearTimeout(pending.get(key(projectId, path)));
    const large = scriptContentIssue(code);
    if (large) {
        set(projectId, { save: 'error', saveError: large });
        return;
    }

    pending.set(
        key(projectId, path),
        setTimeout(() => void saveNow(projectId, path), SAVE_DELAY_MS),
    );
}

export async function replaceScript(projectId: string, path: string, code: string): Promise<ApiResult<{ revision: Revision }>> {
    const read = await api<{ revision: Revision }>(`/projects/${projectId}/scripts/content?path=${encodeURIComponent(path)}`);
    if (!read.ok) {
        return read;
    }
    return api<{ revision: Revision }>(`/projects/${projectId}/scripts/content`, {
        method: 'PUT',
        body: { path, content: code, revision: read.value.revision },
    });
}

/** saves what waits now (Ctrl+S, or before a move) */
export async function flushScripts(projectId: string) {
    const waiting = [...pending.keys()].filter(k => k.startsWith(`${projectId}\n`));
    for (const k of waiting) {
        clearTimeout(pending.get(k));
        await saveNow(projectId, k.slice(projectId.length + 1));
    }
}

/** with git on: commits these scripts as they are being edited (what waits is saved first) */
export async function commitScripts(projectId: string, paths: string[], message: string): Promise<ApiResult<{ commit: string }>> {
    await flushScripts(projectId);
    const result = await api<{ commit: string }>(`/projects/${projectId}/scripts/commit`, { method: 'POST', body: { paths, message } });
    await reloadScripts(projectId);
    if (result.ok) {
        window.dispatchEvent(new Event(CHANGES_CHANGED));
    }
    return result;
}

/** with git on: the script takes git's content (its changes are lost) */
export async function discardScript(projectId: string, path: string): Promise<ApiResult<{ revision: number }>> {
    const result = await api<{ revision: number }>(`/projects/${projectId}/scripts/discard`, { method: 'POST', body: { path } });
    if (result.ok) {
        cancelSaves(atOrUnder(projectId, path));
        forgetEdited(atOrUnder(projectId, path));
        await loadScriptContent(projectId, path, true);
        await reloadScripts(projectId);
        window.dispatchEvent(new Event(CHANGES_CHANGED));
    }
    return result;
}

/** after a conflict: the list and the code loaded, as the server has them now */
export async function reloadAll(projectId: string) {
    forgetEdited(ofProject(projectId));
    await reloadScripts(projectId);
    await Promise.all(Object.keys(projectScripts(projectId).contents).map(path => loadScriptContent(projectId, path, true)));
    set(projectId, { save: 'saved', saveError: undefined });
}

/** renames (moves) a script or a folder with what it holds; null when done, or why not */
export async function renameScriptPath(projectId: string, from: string, text: string): Promise<string | null> {
    await flushScripts(projectId);
    const result = await api<{ path: string }>(`/projects/${projectId}/scripts/move`, {
        method: 'POST',
        body: { from, to: normalizeScriptPath(text) },
    });
    if (result.ok) {
        forgetEdited(atOrUnder(projectId, from));
    }
    await reloadScripts(projectId);
    return errorOf(result);
}

/** deletes a script, or a folder with everything in it */
export async function deleteScriptPath(projectId: string, path: string): Promise<string | null> {
    cancelSaves(atOrUnder(projectId, path));
    forgetEdited(atOrUnder(projectId, path));

    const result = await api<{ path: string }>(`/projects/${projectId}/scripts/delete`, { method: 'POST', body: { path } });
    await reloadScripts(projectId);
    return errorOf(result);
}

async function reloadProjectFromOutside(projectId: string) {
    const listed = await api<ListDto>(`/projects/${projectId}/scripts`);
    if (!listed.ok) {
        return;
    }

    const paths = new Set(listed.value.scripts.map(s => s.path));
    const loaded = Object.entries(projectScripts(projectId).contents).filter(([path]) => paths.has(path));
    const read = await Promise.all(
        loaded
            .filter(([path]) => !edited.has(key(projectId, path)))
            .map(async ([path]) => {
                const content = await api<{ content: string; revision: Revision }>(
                    `/projects/${projectId}/scripts/content?path=${encodeURIComponent(path)}`,
                );
                return [path, content] as const;
            }),
    );

    const now = projectScripts(projectId);
    const scripts = listed.value.scripts.map(s => {
        const kept = edited.has(key(projectId, s.path)) && now.scripts.find(own => own.path === s.path);
        return kept || entryOf(s);
    });
    const next: Partial<ProjectScripts> = {};
    if (!sameJson(scripts, now.scripts)) {
        next.scripts = scripts;
    }
    if (!sameJson(listed.value.folders, now.folders)) {
        next.folders = listed.value.folders;
    }

    let contents = now.contents;
    const writable = () => (contents === now.contents ? (contents = { ...now.contents }) : contents);
    for (const path of Object.keys(now.contents)) {
        if (!paths.has(path) && !edited.has(key(projectId, path))) {
            delete writable()[path];
        }
    }
    for (const [path, content] of read) {
        const own = now.contents[path];
        // typed while it was read: what the page has wins
        if (!own || edited.has(key(projectId, path)) || !content.ok) {
            continue;
        }
        if (own.code !== content.value.content || own.revision !== content.value.revision) {
            writable()[path] = { code: content.value.content, revision: content.value.revision };
        }
    }
    if (contents !== now.contents) {
        next.contents = contents;
    }

    if (Object.keys(next).length > 0) {
        set(projectId, next);
    }
}

/** an edit not saved stays; a project met only through an import (never listed, so still loading) follows too */
const reloadScriptsFromOutside = oneAtATime(() => Promise.all(loadedProjects().map(reloadProjectFromOutside)));

if (typeof window !== 'undefined') {
    onScriptsChangedOutside(() => void reloadScriptsFromOutside());
}

/** who imports a path (a script, or anything in a folder): what a move or a delete would break */
export type ScriptUsage = { flows: { id: string; name: string; project?: string }[]; scripts: string[] };

export async function scriptUsage(projectId: string, path: string): Promise<ScriptUsage> {
    const result = await api<ScriptUsage>(`/projects/${projectId}/scripts/usage?path=${encodeURIComponent(path)}`);
    return result.ok ? result.value : { flows: [], scripts: [] };
}
