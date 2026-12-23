import { Hono } from 'hono';
import { z } from 'zod';
import { signInWithPassword } from '#features/authentication/prove-password';
import { dropExpiredSessions } from '#features/authentication/session';
import { signOut } from '#features/authentication/sign-in';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { noneOnLocalServer } from '../middlewares/local-server';
import { dropSessionCookie, readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { linksRoutes } from './links.routes';
import { setupRoutes } from './setup.routes';
import { tooManyAttempts } from './too-many-attempts';

export type AuthRoutesOptions = SessionConfig & { local: boolean };

const Credentials = z.object({
    email: plainText().trim().min(1, 'Required').max(320, 'Too long'),
    password: plainText().min(1, 'Required'),
});

export function authRoutes(db: Database, { limits, now, local }: AuthRoutesOptions) {
    return new Hono<AppEnv>()
        .use('*', noneOnLocalServer(local, 'sign-in'))
        .route('/setup', setupRoutes(db, { limits, now }))
        .route('/', linksRoutes(db, { limits, now }))
        .post('/password', async c => {
            const parsed = validate(Credentials, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            await dropExpiredSessions(db, limits, now());
            const request = { client: c.get('client'), now: now() };
            const attempt = await signInWithPassword(db, parsed.value, readSessionCookie(c), request);
            if (!attempt.allowed) {
                return tooManyAttempts(c, attempt.waitSeconds);
            }
            if (!attempt.opened) {
                return c.json({ error: { code: 'unauthenticated', message: 'Wrong email or password.' } }, 401);
            }

            writeSessionCookie(c, attempt.opened.value, limits);
            return c.json({ userId: attempt.opened.userId });
        })
        .post('/sign-out', async c => {
            const value = readSessionCookie(c);
            if (value) {
                await signOut(db, value, { client: c.get('client'), now: now() });
            }
            dropSessionCookie(c);
            return c.json({ ok: true });
        });
}
