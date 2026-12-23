import { Hono } from 'hono';
import { z } from 'zod';
import { acceptInvitation, readLink, recoverAccess, type LinkKind } from '#features/users/user-links';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';

const Link = z.object({ token: plainText().min(1, 'Required').max(200, 'Too long') });
const LinkUse = Link.extend({ password: plainText().min(1, 'Required') });

/** the token comes in the body, never in an address: those are logged, here and by proxies */
export function linksRoutes(db: Database, { limits, now }: SessionConfig) {
    const routes = new Hono<AppEnv>();
    for (const kind of ['invitation', 'recovery'] satisfies LinkKind[]) {
        routes.post(`/${kind}/read`, async c => {
            const parsed = validate(Link, await jsonBody(c));
            return parsed.ok ? toHttpResult(c, await readLink(db, kind, parsed.value.token, now())) : toHttpError(c, parsed.error);
        });
    }
    return routes
        .post('/invitation', async c => {
            const parsed = validate(LinkUse, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            const accepted = await acceptInvitation(db, parsed.value, readSessionCookie(c), { client: c.get('client'), now: now() });
            if (!accepted.ok) {
                return toHttpError(c, accepted.error);
            }
            writeSessionCookie(c, accepted.value.value, limits);
            return c.json({ userId: accepted.value.userId });
        })
        .post('/recovery', async c => {
            const parsed = validate(LinkUse, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }
            return toHttpResult(c, await recoverAccess(db, parsed.value, { client: c.get('client'), now: now() }));
        });
}
