import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env';

const RECENT_MS = 10 * 60_000;

export const recentAuthentication = (now: () => Date, local: boolean) =>
    createMiddleware<AppEnv>(async (c, next) => {
        const at = c.get('session')?.authenticatedAt;
        if (!local && (!at || now().getTime() - at.getTime() > RECENT_MS)) {
            return c.json({ error: { code: 'reauthentication-required', message: 'Confirm it is you to go on.' } }, 403);
        }
        await next();
    });
