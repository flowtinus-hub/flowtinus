import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { changePassword } from '#features/authentication/change-password';
import { linkedMethods } from '#features/authentication/external-identities';
import { hasPassword } from '#features/authentication/password';
import { reauthenticateWithPassword } from '#features/authentication/prove-password';
import { endSessions, listSessions, renewSession } from '#features/authentication/session';
import type { SessionConfig } from '#shared/config/session-limits';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { fail } from '#shared/use-cases/use-case-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { passwordSignIn } from '../middlewares/password-sign-in';
import type { recentAuthentication } from '../middlewares/recent-authentication';
import { notSignedIn } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { tooManyAttempts } from './too-many-attempts';

export type SessionRoutesOptions = SessionConfig & { recent: ReturnType<typeof recentAuthentication> };

const Password = z.object({ password: plainText().min(1, 'Required') });
const SessionId = z.object({ id: z.uuid('Invalid') });

/** after authRoutes, which refuses all of /auth on a local server, and sessionAuth */
export function sessionRoutes({ limits, now, methods, recent }: SessionRoutesOptions) {
    const withPasswords = passwordSignIn(methods);
    const requestOf = (c: Context<AppEnv>) => ({ client: c.get('client'), now: now() });
    return new Hono<AppEnv>()
        .get('/sessions', async c => c.json({ items: await listSessions(c.get('useCase').db, c.get('session')!, limits, now()) }))
        .get('/own-methods', async c => {
            const { db, userId } = c.get('useCase');
            const linked = await linkedMethods(db, userId);
            return c.json({
                password: methods.password && (await hasPassword(db, userId)),
                providers: methods.providers.filter(({ id }) => linked.includes(id)).map(({ id, name }) => ({ id, name })),
            });
        })
        .post('/sessions/current/renew', async c => {
            await renewSession(c.get('useCase').db, c.get('session')!.sessionId, now());
            return c.json({ ok: true });
        })
        .post('/sessions/end-others', async c => {
            const { userId, sessionId } = c.get('session')!;
            return c.json({ ended: await endSessions(c.get('useCase').db, userId, { except: sessionId }, requestOf(c)) });
        })
        .delete('/sessions/:id', async c => {
            const parsed = validate(SessionId, { id: c.req.param('id') });
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const ended = await endSessions(c.get('useCase').db, c.get('session')!.userId, { only: parsed.value.id }, requestOf(c));
            return ended > 0 ? c.json({ ended }) : toHttpResult(c, fail('not-found', 'This session is already over.'));
        })
        .post('/reauthenticate', withPasswords, async c => {
            const parsed = validate(Password, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const { db } = c.get('useCase');
            const attempt = await reauthenticateWithPassword(db, c.get('session')!, parsed.value.password, requestOf(c));
            if (!attempt.allowed) {
                return tooManyAttempts(c, attempt.waitSeconds);
            }
            if (attempt.result === 'wrong-password') {
                return c.json({ error: { code: 'wrong-password', message: 'Wrong password.' } }, 403);
            }
            return attempt.result === 'authenticated' ? c.json({ ok: true }) : notSignedIn(c);
        })
        .put('/password', withPasswords, recent, async c => {
            const parsed = validate(Password, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const changed = await changePassword(c.get('useCase').db, c.get('session')!, parsed.value.password, requestOf(c));
            return changed ? toHttpResult(c, changed) : notSignedIn(c);
        });
}
