import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { changePassword } from '#features/authentication/change-password';
import type { OidcAdapter } from '#features/authentication/oidc';
import { unlinkIdentity, usableMethods } from '#features/authentication/own-methods';
import { reauthenticateWithPassword } from '#features/authentication/prove-password';
import { endSessions, listSessions, renewSession } from '#features/authentication/session';
import type { FromSession } from '#features/authentication/started-sign-ins';
import type { SessionConfig } from '#shared/config/session-limits';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { fail } from '#shared/use-cases/use-case-result';
import { validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { passwordSignIn } from '../middlewares/password-sign-in';
import type { recentAuthentication } from '../middlewares/recent-authentication';
import { requestContext } from '../middlewares/request-client';
import { notSignedIn } from '../middlewares/session-auth';
import { EditorPage } from './editor-page';
import { Id, jsonBody, Password } from './request-input';
import { startWithProvider } from './start-with-provider';
import { tooManyAttempts } from './too-many-attempts';

export type SessionRoutesOptions = SessionConfig & {
    recent: ReturnType<typeof recentAuthentication>;
    adapters: Map<string, OidcAdapter>;
};

const Start = z.object({ next: EditorPage.optional() });

/** after authRoutes, which refuses all of /auth on a local server, and sessionAuth */
export function sessionRoutes({ limits, now, methods, recent, adapters }: SessionRoutesOptions) {
    const withPasswords = passwordSignIn(methods);
    const requestOf = requestContext(now);
    const fromSession = (kind: FromSession['kind']) => async (c: Context<AppEnv>) => {
        const parsed = validate(Start, (await jsonBody(c)) ?? {});
        if (!parsed.ok) {
            return toHttpError(c, parsed.error);
        }
        const { userId, sessionId } = c.get('session')!;
        const purpose = { kind, userId, sessionId, startedAt: now().toISOString(), ...parsed.value };
        return startWithProvider(c, c.get('useCase').db, adapters.get(c.req.param('method')!), purpose, now);
    };
    return new Hono<AppEnv>()
        .post('/oidc/:method/reauthenticate', fromSession('reauthentication'))
        .post('/oidc/:method/link', recent, fromSession('link'))
        .delete('/identities/:id', recent, async c => {
            const parsed = validate(Id, { id: c.req.param('id') });
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const unlinked = await unlinkIdentity(c.get('useCase').db, c.get('session')!, parsed.value.id, methods, requestOf(c));
            return unlinked ? toHttpResult(c, unlinked) : notSignedIn(c);
        })
        .get('/sessions', async c => c.json({ items: await listSessions(c.get('useCase').db, c.get('session')!, limits, now()) }))
        .get('/sessions/current', c => {
            c.header('cache-control', 'no-store');
            return c.json({ ok: true });
        })
        .get('/own-methods', async c => {
            const { db, userId } = c.get('useCase');
            const { password, identities } = await usableMethods(db, userId, methods);
            const shown = identities.map(({ id, provider, linkedAt }) => ({
                id,
                method: provider.id,
                name: provider.name,
                linkedAt: linkedAt.toISOString(),
            }));
            return c.json({ password, identities: shown });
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
            const parsed = validate(Id, { id: c.req.param('id') });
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
