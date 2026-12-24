import { Hono } from 'hono';
import { z } from 'zod';
import { newPassword } from '#features/authentication/password';
import { hashOfSecret } from '#features/authentication/secret-value';
import { acceptInvitation, readLink, recoverAccess, type LinkKind } from '#features/users/user-links';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { passwordSignIn } from '../middlewares/password-sign-in';
import { requestContext } from '../middlewares/request-client';
import { readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';

export const LinkToken = z.object({ token: plainText().min(1, 'Required').max(200, 'Too long') });
const LinkUse = LinkToken.extend({ password: plainText().min(1, 'Required') });

/** the token comes in the body, never in an address: those are logged, here and by proxies */
export function linksRoutes(db: Database, { limits, now, methods }: SessionConfig) {
    const byPassword = passwordSignIn(methods);
    const requestOf = requestContext(now);
    const routes = new Hono<AppEnv>();
    for (const kind of ['invitation', 'recovery'] satisfies LinkKind[]) {
        routes.post(`/${kind}/read`, async c => {
            const parsed = validate(LinkToken, await jsonBody(c));
            return parsed.ok ? toHttpResult(c, await readLink(db, kind, parsed.value.token, now())) : toHttpError(c, parsed.error);
        });
    }
    return routes
        .post('/invitation', byPassword, async c => {
            const parsed = validate(LinkUse, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const { token, password } = parsed.value;
            const request = requestOf(c);
            const by = newPassword(password, request.now);
            const accepted = await acceptInvitation(db, hashOfSecret(token), by, readSessionCookie(c), request);
            if (!accepted.ok) {
                return toHttpError(c, accepted.error);
            }
            writeSessionCookie(c, accepted.value.value, limits);
            return c.json({ userId: accepted.value.userId });
        })
        .post('/recovery', byPassword, async c => {
            const parsed = validate(LinkUse, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const { token, password } = parsed.value;
            const request = requestOf(c);
            return toHttpResult(c, await recoverAccess(db, hashOfSecret(token), newPassword(password, request.now), request));
        });
}
