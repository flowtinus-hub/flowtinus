import { confirmIdentity } from '@/auth/reauthentication';
import { currentSession, sessionRefused, sessionSignal, signedInAs } from '@/auth/session';
import { reportReachable, reportUnavailable } from './server-connection';

/*
 * Calls to flowtinus.server. In dev Vite proxies /api to it (vite.config.ts). The browser's session cookie says who is
 * calling; X-Signed-In-As says whose page it is, so the server refuses a page left open from another user. A
 * workspace's data is under /w/<its handle>; the environment's (the runs, the workers, the user and their workspaces) is not.
 */

/** the workspace of the page (its handle), set by its route (WorkspaceScope): the data calls of its pages go to it */
let currentWorkspace = '';

export const setCurrentWorkspace = (handle: string) => {
    currentWorkspace = handle;
};

export const getCurrentWorkspace = () => currentWorkspace;

/** the environment's paths, and a workspace's own (/w/<handle>...), go as they are */
const AS_IS = /^\/(runs|workers|me|workspaces|tokens|health|auth|profile|admin|w)(\/|\?|$)/;

/** the api's address of a path: a workspace's under /w/<handle> (the page's workspace unless given) */
export const apiPath = (path: string, workspace = currentWorkspace) => (AS_IS.test(path) ? path : `/w/${workspace}${path}`);

export type ApiError = {
    code: string;
    message: string;
    /** per field, for validation and conflict errors: { name: 'Already in use' } */
    fields?: Record<string, string>;
};

export type ApiResult<T> = { ok: true; value: T } | { ok: false; error: ApiError };

const UNAVAILABLE: ApiError = { code: 'unavailable', message: 'Server unavailable' };

const SIGNED_OUT: ApiError = { code: 'unauthenticated', message: 'You are signed out' };

const pageUser = (): Record<string, string> => {
    const id = signedInAs();
    return id === null ? {} : { 'x-signed-in-as': id };
};

export async function openStream(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array<ArrayBuffer>> | null> {
    if (currentSession().status !== 'active') {
        return null;
    }

    const response = await fetch(`/api${path}`, {
        headers: { ...pageUser(), accept: 'text/event-stream' },
        signal: signal ? AbortSignal.any([signal, sessionSignal()]) : sessionSignal(),
    });
    if (response.status === 401) {
        const body = (await response.json().catch(() => undefined)) as { error?: ApiError } | undefined;
        sessionRefused(body?.error?.code ?? '');
    }
    return response.ok ? response.body : null;
}

/** a request to the api: the value, or the error the server answered ({ error: { code, message, fields } }) */
export const API_WRITE_DONE = 'flowtinus:api-write-done';

export async function api<T>(
    path: string,
    init: { method?: string; body?: unknown; keepalive?: boolean; signal?: AbortSignal } = {},
): Promise<ApiResult<T>> {
    if (currentSession().status !== 'active') {
        return { ok: false, error: SIGNED_OUT };
    }

    let response: Response;
    try {
        response = await fetch(`/api${apiPath(path)}`, {
            method: init.method ?? 'GET',
            signal: init.signal,
            headers: {
                ...pageUser(),
                ...(init.body === undefined || init.body instanceof Blob ? {} : { 'content-type': 'application/json' }),
            },
            body: init.body === undefined || init.body instanceof Blob ? init.body : JSON.stringify(init.body),
            // a save sent while the page closes still reaches the server
            keepalive: init.keepalive,
        });
    } catch {
        if (!init.signal?.aborted) {
            reportUnavailable();
        }
        return { ok: false, error: UNAVAILABLE };
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) {
        reportReachable();
        if ((init.method ?? 'GET') !== 'GET' && !path.startsWith('/auth/')) {
            window.dispatchEvent(new Event(API_WRITE_DONE));
        }
        return { ok: true, value: body as T };
    }

    const error = (body as { error?: ApiError } | undefined)?.error;
    if (error?.code && error.message) {
        // an answer of ours: the server is there
        reportReachable();
        if (response.status === 401) {
            sessionRefused(error.code);
        }
        if (error.code === 'reauthentication-required' && (await confirmIdentity())) {
            return api(path, init);
        }
        return { ok: false, error };
    }

    // the proxy answers 5xx without a body of ours when the server is down
    if (response.status >= 500) {
        reportUnavailable();
    }

    return { ok: false, error: response.status >= 500 ? UNAVAILABLE : { code: 'http', message: `Request failed (${response.status}).` } };
}
