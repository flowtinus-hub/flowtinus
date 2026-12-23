import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { becomeServerAdminInEmergency, emergencyUser, readEmergencyLink, recoverInEmergency, takeEmergencyLink } from '#features/authentication/emergency-recovery';
import { endEmergencySession } from '#features/authentication/emergency-session';
import type { OidcAdapter } from '#features/authentication/oidc';
import { newPassword } from '#features/authentication/password';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { emergencyOver, emergencySession } from '../middlewares/emergency-session';
import { passwordSignIn } from '../middlewares/password-sign-in';
import { dropSessionCookie, readSessionCookie, writeEmergencyCookie } from '../middlewares/session-auth';
import { LinkToken } from './links.routes';
import { jsonBody } from './request-input';
import { startWithProvider } from './start-with-provider';

export type EmergencyRoutesOptions = SessionConfig & { adapters: Map<string, OidcAdapter> };

const Password = z.object({ password: plainText().min(1, 'Required') });

/** all an emergency session reaches */
export function emergencyRoutes(db: Database, { now, methods, adapters }: EmergencyRoutesOptions) {
    const requestOf = (c: Context<AppEnv>) => ({ client: c.get('client'), now: now() });
    const session = new Hono<AppEnv>()
        .use('*', emergencySession(db, now))
        .get('/', async c => {
            const { expiresAt } = c.get('emergency')!;
            const secondsLeft = Math.ceil((expiresAt.getTime() - now().getTime()) / 1000);
            return c.json({ user: await emergencyUser(db, c.get('emergency')!), expiresAt: expiresAt.toISOString(), secondsLeft });
        })
        .delete('/', async c => {
            await endEmergencySession(db, readSessionCookie(c)!);
            dropSessionCookie(c);
            return c.json({ ok: true });
        })
        .post('/password', passwordSignIn(methods), async c => {
            const parsed = validate(Password, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const request = requestOf(c);
            const by = newPassword(parsed.value.password, request.now);
            const recovered = await recoverInEmergency(db, c.get('emergency')!, by, request);
            return recovered ? toHttpResult(c, recovered) : emergencyOver(c);
        })
        .post('/oidc/:method/start', async c => {
            const { userId, sessionId } = c.get('emergency')!;
            return startWithProvider(c, db, adapters.get(c.req.param('method')), { kind: 'emergency', userId, sessionId }, now);
        })
        .post('/server-admin', async c => {
            const named = await becomeServerAdminInEmergency(db, c.get('emergency')!, requestOf(c));
            return named ? toHttpResult(c, named) : emergencyOver(c);
        });
    return new Hono<AppEnv>()
        .post('/read', async c => {
            const parsed = validate(LinkToken, await jsonBody(c));
            return parsed.ok ? toHttpResult(c, await readEmergencyLink(db, parsed.value.token, now())) : toHttpError(c, parsed.error);
        })
        .post('/', async c => {
            const parsed = validate(LinkToken, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const opened = await takeEmergencyLink(db, parsed.value.token, readSessionCookie(c), requestOf(c));
            if (!opened.ok) {
                return toHttpError(c, opened.error);
            }
            writeEmergencyCookie(c, opened.value);
            return c.json({ ok: true });
        })
        .route('/session', session);
}
