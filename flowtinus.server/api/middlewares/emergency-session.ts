import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { findEmergencySession } from '#features/authentication/emergency-session';
import type { Database } from '#shared/database/database';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';
import { readSessionCookie } from './session-auth';

/** no 401: to the editor that is the end of the session of whoever is signed in */
export const emergencyOver = (c: Context) =>
    toHttpError(c, { code: 'not-found', message: 'No emergency session is open in this browser: it ended, or none was opened.' });

export const emergencySession = (db: Database, now: () => Date) =>
    createMiddleware<AppEnv>(async (c, next) => {
        const value = readSessionCookie(c);
        const session = value ? await findEmergencySession(db, value, now()) : null;
        if (!session) {
            return emergencyOver(c);
        }
        c.set('emergency', session);
        await next();
    });
