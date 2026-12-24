import { Hono } from 'hono';
import { z } from 'zod';
import { signInWithPassword } from '#features/authentication/prove-password';
import { dropExpiredSessions } from '#features/authentication/session';
import { signOut } from '#features/authentication/sign-in';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { noIdentityOnLocalServer } from '../middlewares/local-server';
import { passwordSignIn } from '../middlewares/password-sign-in';
import { requestContext } from '../middlewares/request-client';
import { dropSessionCookie, readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { emergencyRoutes } from './emergency.routes';
import { linksRoutes } from './links.routes';
import { oidcRoutes, type OidcRoutesOptions } from './oidc.routes';
import { setupRoutes } from './setup.routes';
import { tooManyAttempts } from './too-many-attempts';

export type AuthRoutesOptions = OidcRoutesOptions & { local: boolean };

const Credentials = z.object({
    email: plainText().trim().min(1, 'Required').max(320, 'Too long'),
    password: plainText().min(1, 'Required'),
});

export function authRoutes(db: Database, { local, editorUrl, adapters, ...sessions }: AuthRoutesOptions) {
    const { limits, now, methods } = sessions;
    const requestOf = requestContext(now);
    return new Hono<AppEnv>()
        .use('*', noIdentityOnLocalServer(local, 'sign-in'))
        .route('/setup', setupRoutes(db, sessions))
        .route('/', linksRoutes(db, sessions))
        .route('/emergency', emergencyRoutes(db, { ...sessions, adapters }))
        .route('/oidc', oidcRoutes(db, { ...sessions, editorUrl, adapters }))
        .get('/methods', c => c.json({ password: methods.password, providers: methods.providers.map(({ id, name }) => ({ id, name })) }))
        .post('/password', passwordSignIn(methods), async c => {
            const parsed = validate(Credentials, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            await dropExpiredSessions(db, limits, now());
            const request = requestOf(c);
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
                await signOut(db, value, requestOf(c));
            }
            dropSessionCookie(c);
            return c.json({ ok: true });
        });
}
