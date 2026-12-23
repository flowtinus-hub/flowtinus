import { Hono } from 'hono';
import { z } from 'zod';
import { signInWithPassword } from '#features/authentication/prove-password';
import { dropExpiredSessions, endSession } from '#features/authentication/session';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { clientAddress } from '../client-address';
import { dropSessionCookie, readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { tooManyAttempts } from './too-many-attempts';

export type AuthRoutesOptions = SessionConfig & { local: boolean };

const Credentials = z.object({ email: z.string().trim().min(1, 'Required').max(320, 'Too long'), password: z.string().min(1, 'Required') });

export function authRoutes(db: Database, { limits, proxies, now, local }: AuthRoutesOptions) {
    return new Hono<AppEnv>()
        .use('*', async (c, next) => {
            if (local) {
                return c.json({ error: { code: 'conflict', message: 'This is a local server: it has no sign-in.' } }, 409);
            }
            await next();
        })
        .post('/password', async c => {
            const parsed = validate(Credentials, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const from = { address: clientAddress(c, proxies), userAgent: c.req.header('user-agent') };
            const attempt = await signInWithPassword(db, { ...parsed.value, ...from }, now);
            if (!attempt.allowed) {
                return tooManyAttempts(c, attempt.waitSeconds);
            }
            if (!attempt.opened) {
                return c.json({ error: { code: 'unauthenticated', message: 'Wrong email or password.' } }, 401);
            }

            const before = readSessionCookie(c);
            if (before) {
                await endSession(db, before);
            }
            await dropExpiredSessions(db, limits, now());
            writeSessionCookie(c, attempt.opened.value, limits);
            return c.json({ userId: attempt.opened.userId });
        })
        .post('/sign-out', async c => {
            const value = readSessionCookie(c);
            if (value) {
                await endSession(db, value);
            }
            dropSessionCookie(c);
            return c.json({ ok: true });
        });
}
