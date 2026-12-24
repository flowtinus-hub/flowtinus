import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import type { OidcAdapter } from '#features/authentication/oidc';
import { hashOfSecret } from '#features/authentication/secret-value';
import { dropExpiredSessions } from '#features/authentication/session';
import { checkSetupCode, SetupFields } from '#features/authentication/setup';
import { recordWaits } from '#features/authentication/sign-in';
import { takeAddressAttempt } from '#features/authentication/sign-in-attempts';
import { finishSignIn, type Finished } from '#features/authentication/sign-in-with-provider';
import { isFromSession, type FromSession, type SignInPurpose } from '#features/authentication/started-sign-ins';
import { readLink } from '#features/users/user-links';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { requestContext } from '../middlewares/request-client';
import { readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { LinkToken } from './links.routes';
import { EditorPage } from './editor-page';
import { jsonBody } from './request-input';
import { FROM_EMERGENCY, FROM_SESSION, SIGN_IN_COOKIE, startWithProvider, unknownMethod } from './start-with-provider';
import { tooManyAttempts } from './too-many-attempts';

export type OidcRoutesOptions = SessionConfig & { editorUrl: string | undefined; adapters: Map<string, OidcAdapter> };

const Start = z.discriminatedUnion('purpose', [
    z.object({ purpose: z.literal('sign-in'), next: EditorPage.default('/') }),
    LinkToken.extend({ purpose: z.enum(['invitation', 'recovery']) }),
    SetupFields.extend({ purpose: z.literal('setup') }),
]);

const FROM_SESSION_PAGE = '/provider-return';

const PAGE: Record<Exclude<SignInPurpose, FromSession>['kind'], string> = {
    'sign-in': '/login',
    invitation: '/invite',
    recovery: '/recover',
    setup: '/setup',
    emergency: '/emergency',
};

/** the page says it in its own words: no text of the provider's, nor of whoever wrote the address, is shown */
function pageAfter({ purpose, refused }: Finished, state: string | null): string {
    // told by the state when nothing else is left of it: in a window of its own, the sign-in page would open the editor there
    if (!purpose && state?.startsWith(FROM_SESSION)) {
        return `${FROM_SESSION_PAGE}?${new URLSearchParams({ refused: refused ?? 'expired' })}`;
    }
    if (purpose && isFromSession(purpose)) {
        const { kind, next } = purpose;
        return `${FROM_SESSION_PAGE}?${new URLSearchParams({ purpose: kind, ...(next && { next }), ...(refused && { refused }) })}`;
    }
    const query = new URLSearchParams();
    if (purpose?.kind === 'sign-in' && purpose.next !== '/') {
        query.set('next', purpose.next);
    }
    if (refused) {
        query.set('refused', refused);
    } else if (purpose.kind === 'recovery' || purpose.kind === 'emergency') {
        query.set('done', 'true');
    } else if (purpose.kind !== 'sign-in') {
        return '/';
    }
    const kind = purpose?.kind ?? (state?.startsWith(FROM_EMERGENCY) ? 'emergency' : 'sign-in');
    return `${PAGE[kind]}?${query}`;
}

export function oidcRoutes(db: Database, { editorUrl, adapters, ...sessions }: OidcRoutesOptions) {
    const { limits, now } = sessions;
    if (!editorUrl) {
        return new Hono<AppEnv>();
    }

    const requestOf = requestContext(now);

    const purposeOf = async (start: z.output<typeof Start>, request: RequestContext): Promise<UseCaseResult<SignInPurpose>> => {
        if (start.purpose === 'sign-in') {
            return success({ kind: start.purpose, next: start.next });
        }
        if (start.purpose === 'setup') {
            const { code, name, email } = start;
            const checked = await checkSetupCode(db, code, request);
            return checked.ok ? success({ kind: start.purpose, name, email, ...checked.value }) : checked;
        }
        const link = await readLink(db, start.purpose, start.token, request.now);
        return link.ok ? success({ kind: start.purpose, linkHash: hashOfSecret(start.token) }) : link;
    };

    return new Hono<AppEnv>()
        .use('*', async (c, next) => {
            await next();
            c.header('cache-control', 'no-store');
        })
        .post('/:method/start', async c => {
            const adapter = adapters.get(c.req.param('method'));
            if (!adapter) {
                return unknownMethod(c);
            }
            const parsed = validate(Start, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const request = requestOf(c);
            if (parsed.value.purpose === 'setup') {
                const attempt = await takeAddressAttempt(db, request.client.address, request.now);
                await recordWaits(db, null, attempt.starts, request);
                if (!attempt.allowed) {
                    return tooManyAttempts(c, attempt.waitSeconds);
                }
            }
            const purpose = await purposeOf(parsed.value, request);
            if (!purpose.ok) {
                return toHttpError(c, purpose.error);
            }
            return startWithProvider(c, db, adapter, purpose.value, now);
        })
        .get('/:method/return', async c => {
            const adapter = adapters.get(c.req.param('method'));
            const request = requestOf(c);
            await dropExpiredSessions(db, limits, request.now);
            const { search, searchParams } = new URL(c.req.url);
            const finished: Finished = adapter
                ? await finishSignIn(
                      db,
                      adapter,
                      {
                          state: searchParams.get('state'),
                          query: search,
                          browser: getCookie(c, SIGN_IN_COOKIE, 'host'),
                          before: readSessionCookie(c),
                      },
                      sessions,
                      request,
                  )
                : { purpose: null, refused: 'expired' };
            if (!finished.refused && finished.session !== null) {
                writeSessionCookie(c, finished.session, limits);
            }
            return c.redirect(new URL(pageAfter(finished, searchParams.get('state')), editorUrl).href);
        });
}
