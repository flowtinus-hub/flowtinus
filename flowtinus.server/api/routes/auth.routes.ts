import type { BlockList } from 'node:net';
import { Hono } from 'hono';
import { z } from 'zod';
import { PasswordAdapter } from '#features/authentication/password';
import { dropExpiredSessions, endSession, openSession } from '#features/authentication/session';
import { forgiveAttempts, takeAttempt } from '#features/authentication/sign-in-attempts';
import type { SessionLimits } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { clientAddress } from '../client-address';
import { dropSessionCookie, readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';

export type AuthRoutesOptions = { limits: SessionLimits; proxies: BlockList; now: () => Date; local: boolean };

const Credentials = z.object({ email: z.string().trim().min(1, 'Required').max(320, 'Too long'), password: z.string().min(1, 'Required') });

export function authRoutes(db: Database, { limits, proxies, now, local }: AuthRoutesOptions) {
    const password = new PasswordAdapter(db, now);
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

            const from = { email: parsed.value.email, address: clientAddress(c, proxies) };
            const attempt = await takeAttempt(db, from, now());
            if (!attempt.allowed) {
                c.header('Retry-After', String(attempt.waitSeconds));
                const minutes = Math.ceil(attempt.waitSeconds / 60);
                const message = `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
                return c.json({ error: { code: 'too-many-attempts', message } }, 429);
            }

            const proof = await password.prove(parsed.value);
            if (!proof || !('userId' in proof.who)) {
                return c.json({ error: { code: 'unauthenticated', message: 'Wrong email or password.' } }, 401);
            }

            await forgiveAttempts(db, from);
            const before = readSessionCookie(c);
            if (before) {
                await endSession(db, before);
            }
            await dropExpiredSessions(db, limits, now());
            const { userId } = proof.who;
            const { authenticatedAt } = proof;
            writeSessionCookie(c, await openSession(db, { userId, method: password.method, authenticatedAt }, now()), limits);
            return c.json({ userId });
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
