import { createMiddleware } from 'hono/factory';
import { refuseOnLocalServer } from '#features/git/local-server';
import { isLocalHost } from '#shared/config/local-host';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';

const isLocalUrl = (url: string): boolean => URL.canParse(url) && isLocalHost(new URL(url).hostname);

/** No sign-in guards a local server, so no web page may reach it: neither by its own origin nor by a name it points here. */
export const localCallersOnly = () =>
    createMiddleware<AppEnv>(async (c, next) => {
        const host = c.req.header('host');
        const origin = c.req.header('origin');
        if (!isLocalUrl(host === undefined ? c.req.url : `http://${host}`) || (origin !== undefined && !isLocalUrl(origin))) {
            return c.json({ error: { code: 'forbidden', message: 'A local server answers only to this machine, as localhost.' } }, 403);
        }
        await next();
    });

export const noIdentityOnLocalServer = (local: boolean, what: string) =>
    createMiddleware<AppEnv>(async (c, next) => {
        if (local) {
            return c.json({ error: { code: 'conflict', message: `This is a local server: it has no ${what}.` } }, 409);
        }
        await next();
    });

export const gitOffOnLocalServer = (what: string) =>
    createMiddleware<AppEnv>(async (c, next) => {
        const refused = refuseOnLocalServer(c.get('useCase').git, what);
        if (refused && !refused.ok) {
            return toHttpError(c, refused.error);
        }
        await next();
    });
