import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { EMERGENCY_SESSION_MINUTES } from '#features/authentication/emergency-session';
import { contextOf, type Identity } from '#features/authentication/identity';
import { findSession, type SessionIdentity } from '#features/authentication/session';
import { isLocalServer } from '#features/git/local-server';
import type { SessionConfig, SessionLimits } from '#shared/config/session-limits';
import { SEEDED_ADMIN } from '#shared/database/seed-dev';
import type { UseCaseContext } from '#shared/use-cases/use-case-context';
import type { AppEnv } from '../app-env';

const COOKIE = 'flowtinus';
const ATTRIBUTES = { prefix: 'host', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' } as const;

export const readSessionCookie = (c: Context) => getCookie(c, COOKIE, 'host');

export const writeSessionCookie = (c: Context, value: string, limits: SessionLimits) =>
    setCookie(c, COOKIE, value, { ...ATTRIBUTES, maxAge: limits.maxDays * 24 * 60 * 60 });

/** in the place of a session's: a browser has one or the other */
export const writeEmergencyCookie = (c: Context, value: string) =>
    setCookie(c, COOKIE, value, { ...ATTRIBUTES, maxAge: EMERGENCY_SESSION_MINUTES * 60 });

export const dropSessionCookie = (c: Context) => deleteCookie(c, COOKIE, ATTRIBUTES);

export const notSignedIn = (c: Context) => c.json({ error: { code: 'unauthenticated', message: 'Sign in to go on.' } }, 401);

export const sessionAuth = (server: Pick<UseCaseContext, 'db' | 'keyring' | 'git'>, sessions: SessionConfig) =>
    createMiddleware<AppEnv>(async (c, next) => {
        let identity: Identity | null;
        if (isLocalServer(server.git)) {
            identity = { userId: SEEDED_ADMIN.id };
            c.set('stillSignedIn', async () => true);
        } else {
            const cookie = readSessionCookie(c);
            const find = async (): Promise<SessionIdentity | null> => (cookie ? findSession(server.db, cookie, sessions) : null);
            const session = await find();
            if (session) {
                c.set('session', session);
                c.set('stillSignedIn', async () => (await find()) !== null);
            }
            identity = session;
        }
        if (!identity) {
            return notSignedIn(c);
        }

        // the cookie is the browser's, shared by its tabs: a page opened by one user must not act as the next one
        const page = c.req.header('x-signed-in-as');
        if (page !== undefined && page !== identity.userId) {
            return c.json({ error: { code: 'another-user', message: 'Another user signed in in this browser.' } }, 401);
        }

        c.set('useCase', contextOf(identity, { ...server, client: c.get('client') }));
        await next();
    });
