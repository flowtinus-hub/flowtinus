import { useEffect } from 'react';
import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { boundNames, SCRIPT_IMPORT_ROOT, scriptImportLine, scriptImportOfModule, scriptImports, scriptModuleUri } from '@flowtinus/core';
import { loadedProjects, loadScriptContent, projectScripts, SCRIPTS_CHANGED_OUTSIDE, useProjectScripts, watchScripts } from '@/data/scripts/scripts-store';
import { allScripts, scriptByImport, useWorkspaceScripts, watchWorkspaceScripts, workspaceScripts, type WorkspaceScript } from '@/data/scripts/workspace-scripts';
import { useWorkspaceHandle } from '@/data/workspaces/use-workspace';
import { useHostDocument } from '@/host/host';
import { useLocalServer } from '@/lib/server-connection';

self.MonacoEnvironment = {
    getWorker: (_, label) => (label === 'typescript' || label === 'javascript' ? new tsWorker() : new editorWorker()),
};
loader.config({ monaco });

export const ts = monaco.typescript;
ts.typescriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    // the language only: what the runner gives the code besides it (fetch, URL, timers...) comes typed with its globals
    // (the core's SCRIPT_GLOBALS), never the browser's DOM, which is not there when it runs
    lib: ['esnext'],
    strict: false,
    noEmit: true,
    allowNonTsExtensions: true,
    // each component is a module: two open TypeScript components do not fight over the process function
    moduleDetection: 3,
    // the scripts by their import path
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    baseUrl: 'file:///',
    paths: { [`${SCRIPT_IMPORT_ROOT}*`]: [`${SCRIPT_IMPORT_ROOT.slice(1)}*`] },
} as monaco.typescript.CompilerOptions);
// the TypeScript worker sees every model, not only the ones open in an editor: the scripts a code imports are not open
ts.typescriptDefaults.setEagerModelSync(true);
// JavaScript (a MongoDB pipeline or filter) is an expression with the envelope's $variables: not checked
ts.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });

let currentScripts: WorkspaceScript[] = [];
let currentWorkspace = '';

/** what a model may import: every name another script exports, by its import path */
const importable = (model: monaco.editor.ITextModel) => {
    const own = scriptImportOfModule(model.uri.toString());
    return currentScripts.filter(s => s.importPath !== own).flatMap(s => s.exports.map(e => ({ ...e, path: s.importPath })));
};

/** the edit that adds the import of `name` (after the imports at the top), or none when it is imported already */
function importEdit(model: monaco.editor.ITextModel, path: string, name: string, typeOnly: boolean): monaco.languages.TextEdit[] {
    // the code has that name already (imported from this script or another, or its own): a second one would clash
    if (boundNames(model.getValue()).has(name)) {
        return [];
    }

    const lines = model.getLinesContent();
    let after = 0;
    lines.forEach((line, i) => {
        if (/^\s*import\b/.test(line)) {
            after = i + 1;
        }
    });
    return [{ range: new monaco.Range(after + 1, 1, after + 1, 1), text: `${scriptImportLine(path, name, typeOnly)}\n` }];
}

// auto-import: typing a name a script of the workspace exports offers it, and choosing it adds its import at the top
monaco.languages.registerCompletionItemProvider('typescript', {
    provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position);
        // not in an import line itself, and only once something is typed
        if (!word.word || /^\s*import\b/.test(model.getLineContent(position.lineNumber))) {
            return { suggestions: [] };
        }

        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const typed = word.word.toLowerCase();
        const bound = boundNames(model.getValue());
        return {
            // one per script that exports the name (its path beside it); none for a name the code has already (TypeScript
            // offers that one itself)
            suggestions: importable(model)
                .filter(e => e.name.toLowerCase().startsWith(typed) && !bound.has(e.name))
                .map(e => ({
                    label: { label: e.name, description: e.path },
                    kind: e.typeOnly ? monaco.languages.CompletionItemKind.Interface : monaco.languages.CompletionItemKind.Function,
                    detail: `Import from '${e.path}'`,
                    insertText: e.name,
                    range,
                    additionalTextEdits: importEdit(model, e.path, e.name, e.typeOnly),
                })),
        };
    },
});

/** "Cannot find name 'X'" (and "Did you mean...?"): the errors an import fixes */
const MISSING_NAME = new Set([2304, 2552]);

// TypeScript's own quick fixes go through the provider below: its "Add import" would take a relative path
// ('./types', '../billing/scripts/...'), which the runner does not resolve
ts.typescriptDefaults.setModeConfiguration({ ...ts.typescriptDefaults.modeConfiguration, codeActions: false });

type TsTextChange = { span: { start: number; length: number }; newText: string };
type TsCodeFix = { description: string; changes: { fileName: string; textChanges: TsTextChange[] }[] };

/** TypeScript's quick fixes at a range, as Monaco actions, without the imports by a relative path */
async function typescriptFixes(model: monaco.editor.ITextModel, range: monaco.Range, markers: monaco.editor.IMarkerData[]) {
    const codes = markers.map(m => Number(typeof m.code === 'object' ? m.code.value : m.code)).filter(Number.isFinite);
    if (codes.length === 0) {
        return [];
    }

    const worker = await (await ts.getTypeScriptWorker())(model.uri);
    const start = model.getOffsetAt(range.getStartPosition());
    const end = model.getOffsetAt(range.getEndPosition());
    const fixes = (await worker.getCodeFixesAtPosition(model.uri.toString(), start, end, codes, {
        insertSpaces: true,
        tabSize: 2,
    })) as TsCodeFix[];
    if (model.isDisposed()) {
        return [];
    }

    return fixes
        .filter(fix => !fix.changes.some(change => change.textChanges.some(t => /from ['"]\.{1,2}\//.test(t.newText))))
        .map((fix): monaco.languages.CodeAction => ({
            title: fix.description,
            kind: 'quickfix',
            diagnostics: markers,
            edit: {
                edits: fix.changes
                    .filter(change => change.fileName === model.uri.toString())
                    .flatMap(change =>
                        change.textChanges.map(t => {
                            const from = model.getPositionAt(t.span.start);
                            const to = model.getPositionAt(t.span.start + t.span.length);
                            return {
                                resource: model.uri,
                                textEdit: {
                                    range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
                                    text: t.newText,
                                },
                                versionId: model.getVersionId(),
                            };
                        }),
                    ),
            },
        }));
}

// the quick fixes: "Add import from '@w/...'" on a name a script exports, then TypeScript's own
monaco.languages.registerCodeActionProvider('typescript', {
    async provideCodeActions(model, range, context) {
        const actions: monaco.languages.CodeAction[] = [];
        for (const marker of context.markers) {
            const code = Number(typeof marker.code === 'object' ? marker.code.value : marker.code);
            if (!MISSING_NAME.has(code)) {
                continue;
            }

            const name = model.getValueInRange(marker);
            for (const found of importable(model).filter(e => e.name === name)) {
                const edits = importEdit(model, found.path, found.name, found.typeOnly);
                if (edits.length) {
                    actions.push({
                        title: `Add import from '${found.path}'`,
                        kind: 'quickfix',
                        diagnostics: [marker],
                        isPreferred: true,
                        edit: { edits: edits.map(textEdit => ({ resource: model.uri, textEdit, versionId: model.getVersionId() })) },
                    });
                }
            }
        }

        const own = await typescriptFixes(model, monaco.Range.lift(range), context.markers).catch(() => []);
        return { actions: [...actions, ...own], dispose: () => {} };
    },
});

/**
 * Loads the scripts some code imports that are not loaded yet (their models come with them, and the scripts they import
 * then): only what is open and what it needs, never every script of the workspace.
 */
function loadImports(model: monaco.editor.ITextModel) {
    if (!currentWorkspace || model.isDisposed() || model.getLanguageId() !== 'typescript') {
        return;
    }

    const workspace = workspaceScripts(currentWorkspace);
    for (const importPath of scriptImports(model.getValue())) {
        const script = scriptByImport(workspace, importPath);
        if (script && !projectScripts(script.projectId).contents[script.path]) {
            void loadScriptContent(script.projectId, script.path);
        }
    }
}

// each TypeScript model (a component's code, a script) loads what it imports, when it opens and as it is typed
monaco.editor.onDidCreateModel(model => {
    loadImports(model);
    let timer: ReturnType<typeof setTimeout> | undefined;
    model.onDidChangeContent(() => {
        clearTimeout(timer);
        timer = setTimeout(() => loadImports(model), 400);
    });
});

/** the scripts' models as the page has them: one per script loaded, kept as typed, gone with the script */
export function syncScriptModels() {
    const workspace = workspaceScripts(currentWorkspace);
    currentScripts = allScripts(workspace);
    const importOf = new Map(
        currentScripts.map(s => [
            `${s.projectId}
${s.path}`,
            s.importPath,
        ]),
    );
    for (const projectId of loadedProjects()) {
        for (const s of projectScripts(projectId).scripts) {
            importOf.set(
                `${projectId}
${s.path}`,
                s.importPath,
            );
        }
    }

    if (workspace.status === 'ready') {
        const listed = new Set([...importOf.values()].map(scriptModuleUri));
        for (const model of monaco.editor.getModels()) {
            const uri = model.uri.toString();
            if (scriptImportOfModule(uri) && !listed.has(uri)) {
                model.dispose();
            }
        }
    }

    let recheck = false;
    for (const projectId of loadedProjects()) {
        for (const [path, content] of Object.entries(projectScripts(projectId).contents)) {
            const importPath = importOf.get(`${projectId}
${path}`);
            if (!importPath) {
                continue;
            }
            const uri = monaco.Uri.parse(scriptModuleUri(importPath));
            const model = monaco.editor.getModel(uri);
            if (!model) {
                monaco.editor.createModel(content.code, 'typescript', uri);
                recheck = true;
            } else if (model.getValue() !== content.code) {
                model.setValue(content.code);
                recheck = true;
            }
        }
    }

    // a script that arrived or changed after some code was checked: Monaco checks only the code that changes, so what
    // it marked (a missing import, a removed export) stays marked; the same options again make it check everything open
    if (recheck) {
        ts.typescriptDefaults.setCompilerOptions(ts.typescriptDefaults.getCompilerOptions());
    }

    // the list came after some code was open: what it imports can load now
    monaco.editor.getModels().forEach(loadImports);
}

const FOLLOW_DISK_MS = 2_000;

const followOutside = () => window.dispatchEvent(new Event(SCRIPTS_CHANGED_OUTSIDE));
const onVisible = () => document.visibilityState === 'visible' && followOutside();
let following = 0;
let polling = 0;
let poll: ReturnType<typeof setInterval> | undefined;

function startFollowing(local: boolean) {
    if (following++ === 0) {
        window.addEventListener('focus', followOutside);
        document.addEventListener('visibilitychange', onVisible);
    }
    if (local && polling++ === 0) {
        poll = setInterval(() => !document.hidden && followOutside(), FOLLOW_DISK_MS);
    }
    return () => {
        if (--following === 0) {
            window.removeEventListener('focus', followOutside);
            document.removeEventListener('visibilitychange', onVisible);
        }
        if (local && --polling === 0) {
            clearInterval(poll);
        }
    };
}

/** keeps the workspace's scripts (the ones loaded) as Monaco models while an editor that uses them is open */
export function useScriptModels(projectId: string) {
    useProjectScripts(projectId);
    useWorkspaceScripts();
    const workspace = useWorkspaceHandle();
    // a host document is the extension's webview, which follows its own scriptsChanged (its /health says local too)
    const hosted = useHostDocument() !== null;
    const local = useLocalServer();
    useEffect(() => (hosted ? undefined : startFollowing(local)), [hosted, local]);
    useEffect(() => {
        currentWorkspace = workspace;
        syncScriptModels();
        const stopScripts = watchScripts(syncScriptModels);
        const stopWorkspace = watchWorkspaceScripts(syncScriptModels);
        return () => {
            stopScripts();
            stopWorkspace();
        };
    }, [workspace]);
}
