import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A browser sends the cookie whoever wrote the page, and says in Origin which page it was. */
export const ownOriginOnWrites = (editorUrl: string | undefined) =>
    createMiddleware<AppEnv>(async (c, next) => {
        const own = new URL(editorUrl ?? c.req.url).origin;
        if (!READS.has(c.req.method) && c.req.header('origin') !== own) {
            return c.json({ error: { code: 'forbidden', message: `Changes are taken only from the editor at ${own}.` } }, 403);
        }
        await next();
    });
