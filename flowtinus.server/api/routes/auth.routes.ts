import { Hono } from 'hono';
import { z } from 'zod';
import { PasswordAdapter } from '#features/authentication/password';
import { dropExpiredSessions } from '#features/authentication/session';
import { recordFailedSignIn, recordWaits, signIn, signOut } from '#features/authentication/sign-in';
import { forgiveAttempts, takeAttempt } from '#features/authentication/sign-in-attempts';
import type { SessionLimits } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { noneOnLocalServer } from '../middlewares/local-server';
import { dropSessionCookie, readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { setupRoutes } from './setup.routes';
import { tooManyAttempts } from './too-many-attempts';

export type AuthRoutesOptions = { limits: SessionLimits; now: () => Date; local: boolean };

const Credentials = z.object({
    email: plainText().trim().min(1, 'Required').max(320, 'Too long'),
    password: plainText().min(1, 'Required'),
});

export function authRoutes(db: Database, { limits, now, local }: AuthRoutesOptions) {
    const password = new PasswordAdapter(db, now);
    return new Hono<AppEnv>()
        .use('*', noneOnLocalServer(local, 'sign-in'))
        .route('/setup', setupRoutes(db, { limits, now, method: password.method }))
        .post('/password', async c => {
            const parsed = validate(Credentials, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const from = { email: parsed.value.email, address: c.get('client').address };
            const request = { client: c.get('client'), now: now() };
            const attempt = await takeAttempt(db, from, request.now);
            if (!attempt.allowed) {
                await recordWaits(db, from.email, attempt.starts, request);
                return tooManyAttempts(c, attempt.waitSeconds);
            }

            const proof = await password.prove(parsed.value);
            if (!proof || !('userId' in proof.who)) {
                await recordFailedSignIn(db, from.email, attempt.starts, request);
                return c.json({ error: { code: 'unauthenticated', message: 'Wrong email or password.' } }, 401);
            }

            await forgiveAttempts(db, from);
            await dropExpiredSessions(db, limits, now());
            const { userId } = proof.who;
            const { authenticatedAt } = proof;
            const session = { userId, method: password.method, authenticatedAt };
            writeSessionCookie(c, await signIn(db, session, readSessionCookie(c), request), limits);
            return c.json({ userId });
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
