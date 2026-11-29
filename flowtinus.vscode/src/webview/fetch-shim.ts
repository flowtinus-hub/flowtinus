// Inside VS Code the editor's fetch('/api/...') goes to the extension by postMessage, and its answer comes back the same
// way (src/flow-editor.ts answers it).
import type { FromExtension, ToExtension } from '../messages';

declare const acquireVsCodeApi: () => { postMessage(message: ToExtension): void };

const vscode = acquireVsCodeApi();

export const toExtension = (message: ToExtension) => vscode.postMessage(message);

const listeners = new Set<(message: FromExtension) => void>();

/** the extension's messages other than the answers */
export function onExtension(listener: (message: FromExtension) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const waiting = new Map<number, (answer: { status: number; body: unknown }) => void>();
let next = 0;

window.addEventListener('message', (event: MessageEvent<FromExtension>) => {
    const message = event.data;
    if (message.type === 'answer') {
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
        return;
    }
    if (message.type === 'flush') {
        // the document is about to be saved: the page saves what is pending now, as when it is hidden. Its request is
        // posted before this returns, so the extension has it before "flushed"
        window.dispatchEvent(new Event('pagehide'));
        toExtension({ type: 'flushed' });
        return;
    }
    listeners.forEach(listener => listener(message));
});

const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    if (!url.startsWith('/api/')) {
        return realFetch(input, init);
    }
    const id = next++;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    toExtension({ type: 'api', id, method: init?.method ?? 'GET', path: url.slice('/api'.length), body });
    return new Promise(resolve =>
        waiting.set(id, answer =>
            resolve(new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })),
        ),
    );
};
