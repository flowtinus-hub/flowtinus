import { createHash, randomBytes } from 'node:crypto';
import { parse } from 'yaml';
import * as vscode from 'vscode';
import { repoEntry, repoFlowFromYaml, repoFlowToYaml, unknownKeyErrors, type FlowFile, type RepoFlow } from '@flowtinus/core';
import { flowDto, ok, projectIdOf, refused, treeAnswer, type Answer } from './api';
import { callLocalServer, runBlocked, saveTree, showRefusal } from './local-server';
import type { FileError, FlowState, FromExtension, ToExtension } from './messages';
import { openScript } from './scripts';
import type { RepoTree, Trees } from './tree';

export const FLOW_EDITOR = 'flowtinus.flow';

// a save waits at most this long for the page to hand over what is pending
const FLUSH_MS = 1_000;

const revisionOf = (text: string) => createHash('sha1').update(text).digest('hex');

const UNAVAILABLE = refused(501, 'unavailable', 'This is not available in VS Code.');

// the run's progress is asked for every half second instead (the page does so when this stream fails)
const NO_STREAM = refused(501, 'unavailable', 'The run is followed by asking for it.');

const NO_LOCAL_SERVER = refused(503, 'unavailable', 'The local server is not running.');

/** the local server's answer; with none, `none` */
async function fromLocalServer(method: string, path: string, body: unknown, none: Answer = NO_LOCAL_SERVER): Promise<Answer> {
    const answer = await callLocalServer(method, path, body);
    if (!answer) {
        return none;
    }
    // an answer with no error of ours would put the page offline
    const error = (answer.body as { error?: { code?: unknown } } | undefined)?.error;
    return answer.status >= 400 && !error?.code ? refused(answer.status, 'http', `The local server answered ${answer.status}.`) : answer;
}

const lineOf = (message: string) => {
    const match = /at line (\d+)/.exec(message);
    return match ? Number(match[1]) - 1 : null;
};

type Read = { ok: true; repoFlow: RepoFlow } | { ok: false; errors: FileError[] };

/** the document's text as the canvas takes it: a flow its reader accepts, with no key a save would drop */
function readFlow(text: string, name: string): Read {
    const read = repoFlowFromYaml(text, name);
    if (!read.ok) {
        return { ok: false, errors: read.errors.map(message => ({ message, line: lineOf(message) })) };
    }
    const unknown = unknownKeyErrors(text, 'flow.schema.json');
    return unknown.length ? { ok: false, errors: unknown.map(message => ({ message, line: null })) } : { ok: true, repoFlow: read.value };
}

function rawId(text: string): string {
    try {
        const data: unknown = parse(text);
        const id = data && typeof data === 'object' ? (data as Record<string, unknown>).id : undefined;
        return typeof id === 'string' ? id : '';
    } catch {
        return '';
    }
}

const fullRange = (document: vscode.TextDocument) => new vscode.Range(0, 0, document.lineCount, 0);

/**
 * The visual editor of a flow file: the web editor's page in a webview, on the file's text document. Its draft is read
 * from the document and saved into it (the canonical form of the whole file), so undo, dirty and save are VS Code's;
 * the rest of the tree comes from the extension's index. A document that is not a file (a side of a diff) opens as text,
 * unless the visual editor was asked for: then read-only.
 */
export class FlowEditorProvider implements vscode.CustomTextEditorProvider {
    private readonly panels = new Map<vscode.TextDocument, FlowPanel>();
    /** the non-file documents opened in the visual editor on purpose (read-only) */
    readonly visualRequests = new Set<string>();

    constructor(
        private readonly extension: vscode.Uri,
        private readonly trees: Trees,
    ) {}

    resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
        const requested = this.visualRequests.delete(document.uri.toString());
        if (document.uri.scheme !== 'file' && !requested) {
            panel.webview.html = '<!doctype html><body></body>';
            reopenAsText(panel);
            return;
        }
        const flow = new FlowPanel(document, panel, this.extension, this.trees, document.uri.scheme !== 'file');
        this.panels.set(document, flow);
        panel.onDidDispose(() => {
            if (this.panels.get(document) === flow) {
                this.panels.delete(document);
            }
            flow.dispose();
        });
    }

    /** a document changed: its canvas follows, and the others' names may have changed */
    changed(document: vscode.TextDocument): void {
        this.panels.get(document)?.changed();
    }

    /** the document is about to be saved: what its canvas has pending goes into it first */
    willSave(event: vscode.TextDocumentWillSaveEvent): void {
        const flow = this.panels.get(event.document);
        if (flow) {
            event.waitUntil(flow.flush());
        }
    }
}

function reopenAsText(panel: vscode.WebviewPanel) {
    const reopen = () => void vscode.commands.executeCommand('workbench.action.reopenTextEditor');
    if (panel.active) {
        reopen();
        return;
    }
    const waiting = panel.onDidChangeViewState(() => {
        if (panel.active) {
            waiting.dispose();
            reopen();
        }
    });
}

class FlowPanel {
    private readonly subscriptions: vscode.Disposable[] = [];
    private route = '';
    /** the page read a valid draft once (until then, a valid text loads the page again) */
    private served = false;
    /** our own edit is being applied: the page knows already */
    private applying = false;
    private flushing: { done: (edits: vscode.TextEdit[]) => void; text?: string } | null = null;

    constructor(
        private readonly document: vscode.TextDocument,
        private readonly panel: vscode.WebviewPanel,
        private readonly extension: vscode.Uri,
        private readonly trees: Trees,
        private readonly readOnly: boolean,
    ) {
        panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(extension, 'out', 'webview')] };
        this.subscriptions.push(panel.webview.onDidReceiveMessage((message: ToExtension) => this.received(message)));
        this.load();
    }

    private get name(): string {
        const at = this.place();
        const entry = at && repoEntry(at.path);
        return entry?.kind === 'flow' ? entry.name : this.document.uri.path.replace(/^.*\//, '').replace(/\.flow\.yaml$/, '');
    }

    /** where the file is in the tree (a diff side: where its file is) */
    private place() {
        const at = this.trees.at(this.document.uri.fsPath);
        const entry = at && repoEntry(at.path);
        return at && entry?.kind === 'flow' ? { ...at, entry } : undefined;
    }

    private state(): FlowState {
        const at = this.place();
        const text = this.document.getText();
        const read = readFlow(text, this.name);
        const outside: FileError[] = at ? [] : [{ message: 'This file is not in a workspace of the tree, where flows live.', line: null }];
        return {
            workspace: at?.entry.workspace ?? '',
            projectId: at ? projectIdOf(at.tree, at.entry.workspace, at.entry.project) : '',
            // a text with no id still opens the page (its banner says why there is nothing to show)
            flowId: (read.ok ? read.repoFlow.flow.id : undefined) ?? (rawId(text) || 'no-id'),
            readOnly: this.readOnly,
            errors: [...outside, ...(read.ok ? [] : read.errors)],
        };
    }

    private load() {
        const state = this.state();
        this.route = `${state.workspace}/${state.projectId}/${state.flowId}`;
        this.served = false;
        const webview = this.panel.webview;
        const file = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extension, 'out', 'webview', name)).toString();
        const nonce = randomBytes(16).toString('base64');
        const csp = [
            "default-src 'none'",
            `img-src ${webview.cspSource} data: blob:`,
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `font-src ${webview.cspSource} data:`,
            `script-src 'nonce-${nonce}'`,
            'worker-src blob:',
        ].join('; ');
        const json = JSON.stringify(state).replace(/</g, '\\u003c');
        webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${file('editor.css')}">
<script type="application/json" id="flow-state">${json}</script>
</head>
<body>
<div id="root"></div>
<script type="module" nonce="${nonce}" src="${file('editor.js')}"></script>
</body>
</html>`;
    }

    private post(message: FromExtension) {
        void this.panel.webview.postMessage(message);
    }

    changed(): void {
        const state = this.state();
        // a valid text of another flow id, project or place, or a first valid text: the page opens it again (an invalid
        // text keeps the page on its last valid version)
        const valid = state.errors.length === 0;
        if (valid && (`${state.workspace}/${state.projectId}/${state.flowId}` !== this.route || !this.served)) {
            this.load();
            return;
        }
        this.post({ type: 'state', state });
        if (!this.applying) {
            this.post({ type: 'changed' });
        }
    }

    flush(): Promise<vscode.TextEdit[]> {
        return new Promise(resolve => {
            const timer = setTimeout(() => done([]), FLUSH_MS);
            const done = (edits: vscode.TextEdit[]) => {
                clearTimeout(timer);
                this.flushing = null;
                resolve(edits);
            };
            this.flushing = { done };
            this.post({ type: 'flush' });
        });
    }

    private received(message: ToExtension) {
        if (message.type === 'flushed') {
            const flushing = this.flushing;
            flushing?.done(
                flushing.text === undefined
                    ? []
                    : [vscode.TextEdit.replace(fullRange(this.document), flushing.text), vscode.TextEdit.setEndOfLine(vscode.EndOfLine.LF)],
            );
            return;
        }
        if (message.type === 'openText') {
            const line = message.line ?? 0;
            void vscode.window.showTextDocument(this.document, {
                viewColumn: vscode.ViewColumn.Beside,
                selection: new vscode.Range(line, 0, line, 0),
            });
            return;
        }
        if (message.type === 'openScript') {
            const at = this.place();
            void openScript(at?.tree, message.importPath);
            return;
        }
        void Promise.resolve(this.answer(message.method, message.path, message.body)).then(({ status, body }) =>
            this.post({ type: 'answer', id: message.id, status, body }),
        );
    }

    private answer(method: string, path: string, body: unknown): Promise<Answer> | Answer {
        const at = this.place();
        const state = this.state();
        const own = `/w/${state.workspace}/flows/${state.flowId}`;
        const route = path.split('?')[0]!;
        if (route === `${own}/draft`) {
            return method === 'PUT' ? this.save(body as { revision: unknown; flow: FlowFile }) : this.draft();
        }
        if (route === own && method === 'GET' && at) {
            return ok(flowDto({ id: state.flowId, projectId: state.projectId, folders: at.entry.folders, name: at.entry.name }));
        }
        if (route === `${own}/runs` && method === 'POST' && at) {
            return this.run(at.tree, path, body);
        }
        if (/^\/runs\/[^/]+\/events$/.test(route)) {
            return NO_STREAM;
        }
        if (
            (/^\/runs\/[^/]+$/.test(route) && method === 'GET') ||
            (/^\/runs\/[^/]+\/cancel$/.test(route) && method === 'POST') ||
            (route === `${own}/last-run` && method === 'GET') ||
            (route.startsWith(`${own}/pins/`) && (method === 'PUT' || method === 'DELETE')) ||
            (/^\/w\/[^/]+\/projects\/[^/]+\/calls$/.test(route) && method === 'GET')
        ) {
            return fromLocalServer(method, path, body);
        }
        if (route === `${own}/pins` && method === 'GET') {
            // the canvas does not open without its pins: none when the local server is not running or has not read
            // this flow yet (it reads the disk at its next scan or Run)
            return fromLocalServer(method, path, body).then(answer => (answer.status === 200 ? answer : ok({ pins: {} })));
        }
        if (/^\/w\/[^/]+\/(secrets|variables)$/.test(route) && method === 'GET') {
            return fromLocalServer(method, path, body, ok({ items: [] }));
        }
        return (at && treeAnswer(at.tree, method, path)) ?? UNAVAILABLE;
    }

    /** a test run on the local server, of the tree as saved: only when that server serves this clone */
    private async run(tree: RepoTree, path: string, body: unknown): Promise<Answer> {
        const blocked = await runBlocked(tree);
        if (blocked) {
            return refused(409, 'run-off', blocked);
        }
        const unsaved = await saveTree(tree);
        if (unsaved) {
            return unsaved;
        }
        const answer = await fromLocalServer('POST', path, body);
        // the local server reconciles the disk first: a tree that is not valid is its only conflict
        const error = (answer.body as { error?: { code?: string; message?: string } } | undefined)?.error;
        if (error?.code === 'conflict' && error.message) {
            showRefusal(error.message);
        }
        return answer;
    }

    private draft(): Answer {
        const text = this.document.getText();
        const read = readFlow(text, this.name);
        if (!read.ok) {
            return refused(422, 'invalid', read.errors.map(e => e.message).join('\n'));
        }
        this.served = true;
        return ok({ flow: { ...read.repoFlow.flow, name: this.name }, revision: revisionOf(text) });
    }

    private save({ revision, flow }: { revision: unknown; flow: FlowFile }): Promise<Answer> | Answer {
        const text = this.document.getText();
        if (this.readOnly) {
            return refused(409, 'conflict', 'This is a version of the flow, shown read-only: nothing was written.');
        }
        const read = readFlow(text, this.name);
        if (!read.ok) {
            return refused(409, 'conflict', 'The file is not a valid flow now: fix its text first. Nothing was written.');
        }
        if (revision !== revisionOf(text)) {
            return refused(
                409,
                'conflict',
                'This flow changed in its file since it was opened, and the change cannot be merged with yours: nothing was written. Reload it from its file.',
            );
        }
        const { flow: _flow, ...triggers } = read.repoFlow;
        const written = repoFlowToYaml({ ...flow, id: read.repoFlow.flow.id, name: this.name }, triggers);
        if (written === text) {
            return ok({ revision: revisionOf(text) });
        }
        // a save of the document is waiting for this: the edit goes with it
        if (this.flushing) {
            this.flushing.text = written;
            return ok({ revision: revisionOf(written) });
        }
        const edit = new vscode.WorkspaceEdit();
        edit.set(this.document.uri, [
            vscode.TextEdit.replace(fullRange(this.document), written),
            vscode.TextEdit.setEndOfLine(vscode.EndOfLine.LF),
        ]);
        this.applying = true;
        return Promise.resolve(vscode.workspace.applyEdit(edit)).then(
            applied => {
                this.applying = false;
                return applied
                    ? ok({ revision: revisionOf(this.document.getText()) })
                    : refused(409, 'conflict', 'VS Code did not take the edit: nothing was written. Reload it from its file.');
            },
            () => {
                this.applying = false;
                return refused(409, 'conflict', 'VS Code did not take the edit: nothing was written. Reload it from its file.');
            },
        );
    }

    dispose(): void {
        this.flushing?.done([]);
        this.subscriptions.forEach(s => s.dispose());
    }
}
