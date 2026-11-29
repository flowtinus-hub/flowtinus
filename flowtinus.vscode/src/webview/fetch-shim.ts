import type { FromExtension, ToExtension } from '../messages';

declare const acquireVsCodeApi: () => { postMessage(message: ToExtension): void };

const vscode = acquireVsCodeApi();

export const toExtension = (message: ToExtension) => vscode.postMessage(message);

const listeners = new Set<(message: FromExtension) => void>();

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

const pathOf = (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input : new URL(input.url);
    return typeof url === 'string' ? url : url.pathname + url.search;
};

function ask(method: string, path: string, text: string | undefined): Promise<Response> {
    const id = next++;
    toExtension({ type: 'api', id, method, path: path.slice('/api'.length), body: text ? (JSON.parse(text) as unknown) : undefined });
    return new Promise(resolve =>
        waiting.set(id, answer =>
            resolve(new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })),
        ),
    );
}

window.fetch = (input, init) => {
    const path = pathOf(input);
    if (!path.startsWith('/api/')) {
        return realFetch(input, init);
    }
    const body = init?.body ?? undefined;
    if (!(input instanceof Request) && (body === undefined || typeof body === 'string')) {
        return ask(init?.method?.toUpperCase() ?? 'GET', path, body);
    }
    // only a string body is asked for before fetch returns, which "flush" counts on
    const request = new Request(input, init);
    return request.text().then(text => ask(request.method, path, text));
};
