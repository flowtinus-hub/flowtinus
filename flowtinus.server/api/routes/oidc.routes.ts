import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { SignInRefused } from '#features/authentication/identity';
import { OidcAdapter } from '#features/authentication/oidc';
import { dropExpiredSessions } from '#features/authentication/session';
import { checkSetupCode, SetupFields } from '#features/authentication/setup';
import { recordWaits } from '#features/authentication/sign-in';
import { takeAddressAttempt } from '#features/authentication/sign-in-attempts';
import { finishSignIn, type Finished } from '#features/authentication/sign-in-with-provider';
import { keepStarted, newBrowserValue, STARTED_MINUTES, type SignInPurpose } from '#features/authentication/started-sign-ins';
import { linkHashOf, readLink } from '#features/users/user-links';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import type { Logger } from '#shared/logging/logger';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { LinkToken } from './links.routes';
import { jsonBody } from './request-input';
import { tooManyAttempts } from './too-many-attempts';

export type OidcRoutesOptions = SessionConfig & { editorUrl: string | undefined; logger?: Logger };

/** of the browser, not of one sign-in: two tabs may each be on their way to a provider */
const COOKIE = 'flowtinus-sign-in';

const INSIDE = 'http://inside.invalid';

/** a page of the editor, which looks at it again when it goes there: never another address */
const Next = plainText()
    .max(2000, 'Too long')
    .refine(
        next => next.startsWith('/') && URL.canParse(next, INSIDE) && new URL(next, INSIDE).origin === INSIDE,
        'Not a page of the editor',
    )
    .default('/');

const Start = z.discriminatedUnion('purpose', [
    z.object({ purpose: z.literal('sign-in'), next: Next }),
    LinkToken.extend({ purpose: z.enum(['invitation', 'recovery']) }),
    SetupFields.extend({ purpose: z.literal('setup') }),
]);

const PAGE: Record<SignInPurpose['kind'], string> = { 'sign-in': '/login', invitation: '/invite', recovery: '/recover', setup: '/setup' };

/** the page says it in its own words: no text of the provider's, nor of whoever wrote the address, is shown */
function pageAfter({ purpose, refused }: Finished): string {
    const query = new URLSearchParams();
    if (purpose?.kind === 'sign-in' && purpose.next !== '/') {
        query.set('next', purpose.next);
    }
    if (refused) {
        query.set('refused', refused);
    } else if (purpose.kind === 'recovery') {
        query.set('done', 'true');
    } else if (purpose.kind !== 'sign-in') {
        return '/';
    }
    return `${PAGE[purpose?.kind ?? 'sign-in']}?${query}`;
}

export function oidcRoutes(db: Database, { editorUrl, logger, ...sessions }: OidcRoutesOptions) {
    const { limits, now, methods } = sessions;
    if (!editorUrl) {
        if (methods.providers.length > 0) {
            throw new Error('A provider needs the address of the editor to return to.');
        }
        return new Hono<AppEnv>();
    }

    const adapters = new Map(methods.providers.map(provider => [provider.id, new OidcAdapter(provider, editorUrl, logger)]));
    const requestOf = (c: Context<AppEnv>): RequestContext => ({ client: c.get('client'), now: now() });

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
        return link.ok ? success({ kind: start.purpose, linkHash: linkHashOf(start.token) }) : link;
    };

    return new Hono<AppEnv>()
        .use('*', async (c, next) => {
            await next();
            c.header('cache-control', 'no-store');
        })
        .post('/:method/start', async c => {
            const adapter = adapters.get(c.req.param('method'));
            if (!adapter) {
                return toHttpError(c, { code: 'not-found', message: 'This server has no such sign-in method.' });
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

            const browser = getCookie(c, COOKIE, 'host') || newBrowserValue();
            try {
                const { url, checks } = await adapter.start();
                await keepStarted(db, { method: adapter.method, browser, checks, purpose: purpose.value }, now());
                setCookie(c, COOKIE, browser, {
                    prefix: 'host',
                    path: '/',
                    httpOnly: true,
                    secure: true,
                    sameSite: 'Lax',
                    maxAge: STARTED_MINUTES * 60,
                });
                return c.json({ url });
            } catch (error) {
                if (!(error instanceof SignInRefused)) {
                    throw error;
                }
                const message = `${adapter.provider.name} does not answer as it should. Try again in a moment.`;
                return toHttpError(c, { code: 'unavailable', message });
            }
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
                          browser: getCookie(c, COOKIE, 'host'),
                          before: readSessionCookie(c),
                      },
                      request,
                  )
                : { purpose: null, refused: 'expired' };
            if (!finished.refused && finished.session !== null) {
                writeSessionCookie(c, finished.session, limits);
            }
            return c.redirect(new URL(pageAfter(finished), editorUrl).href);
        });
}
