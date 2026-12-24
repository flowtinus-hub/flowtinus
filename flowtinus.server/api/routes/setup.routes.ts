import { Hono } from 'hono';
import { newPassword } from '#features/authentication/password';
import { isSetupOpen, setupCodeHash, SetupFields, setUpServer } from '#features/authentication/setup';
import { recordWaits, signIn } from '#features/authentication/sign-in';
import { takeAddressAttempt } from '#features/authentication/sign-in-attempts';
import { toHttpError } from '#shared/use-cases/to-http-result';
import { plainText, validate } from '#shared/use-cases/validate';
import type { SessionConfig } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import type { AppEnv } from '../app-env';
import { passwordSignIn } from '../middlewares/password-sign-in';
import { requestContext } from '../middlewares/request-client';
import { readSessionCookie, writeSessionCookie } from '../middlewares/session-auth';
import { jsonBody } from './request-input';
import { tooManyAttempts } from './too-many-attempts';

const SetupCommand = SetupFields.extend({ password: plainText().min(1, 'Required') });

export function setupRoutes(db: Database, { limits, now, methods }: SessionConfig) {
    const requestOf = requestContext(now);
    return new Hono<AppEnv>()
        .get('/', async c => c.json({ open: await isSetupOpen(db) }))
        .post('/', passwordSignIn(methods), async c => {
            const parsed = validate(SetupCommand, await jsonBody(c));
            if (!parsed.ok) {
                return toHttpError(c, parsed.error);
            }

            const request = requestOf(c);
            const attempt = await takeAddressAttempt(db, request.client.address, request.now);
            await recordWaits(db, null, attempt.starts, request);
            if (!attempt.allowed) {
                return tooManyAttempts(c, attempt.waitSeconds);
            }

            const { code, name, email, password } = parsed.value;
            const byPassword = newPassword(password, request.now);
            const made = await setUpServer(db, { codeHash: setupCodeHash(code), name, email, signIn: byPassword }, request);
            if (!made.ok) {
                return toHttpError(c, made.error);
            }

            const session = { ...made.value, method: byPassword.method, authenticatedAt: byPassword.authenticatedAt };
            writeSessionCookie(c, await signIn(db, session, readSessionCookie(c), request), limits);
            return c.json(made.value, 201);
        });
}
