import { createMiddleware } from 'hono/factory';
import { isRecent } from '#features/authentication/session';
import type { AppEnv } from '../app-env';

export const recentAuthentication = (now: () => Date, local: boolean) =>
    createMiddleware<AppEnv>(async (c, next) => {
        if (!local && !isRecent(c.get('session')?.authenticatedAt, now())) {
            return c.json({ error: { code: 'reauthentication-required', message: 'Confirm it is you to go on.' } }, 403);
        }
        await next();
    });
