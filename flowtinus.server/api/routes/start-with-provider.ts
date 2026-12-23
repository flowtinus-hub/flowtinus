import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { SignInRefused } from '#features/authentication/identity';
import type { OidcAdapter } from '#features/authentication/oidc';
import { newSecretValue } from '#features/authentication/secret-value';
import { isFromSession, keepStarted, STARTED_MINUTES, type SignInPurpose } from '#features/authentication/started-sign-ins';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';

/** of the browser, not of one sign-in: two tabs may each be on their way to a provider */
export const SIGN_IN_COOKIE = 'flowtinus-sign-in';

/** starts the state of what a session asked for */
export const FROM_SESSION = 'session.';

export const FROM_EMERGENCY = 'emergency.';

const statePrefixOf = (purpose: SignInPurpose) =>
    isFromSession(purpose) ? FROM_SESSION : purpose.kind === 'emergency' ? FROM_EMERGENCY : '';

export const unknownMethod = (c: Context) => toHttpError(c, { code: 'not-found', message: 'This server has no such sign-in method.' });

export async function startWithProvider(
    c: Context<AppEnv>,
    db: Database,
    adapter: OidcAdapter | undefined,
    purpose: SignInPurpose,
    now: () => Date,
) {
    if (!adapter) {
        return unknownMethod(c);
    }

    c.header('cache-control', 'no-store');
    const browser = getCookie(c, SIGN_IN_COOKIE, 'host') || newSecretValue();
    const statePrefix = statePrefixOf(purpose);
    try {
        // linking too: the session the browser has at the provider may be another person's
        const { url, checks } = await adapter.start({ again: statePrefix !== '', statePrefix });
        await keepStarted(db, { method: adapter.method, browser, checks, purpose }, now());
        setCookie(c, SIGN_IN_COOKIE, browser, {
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
}
