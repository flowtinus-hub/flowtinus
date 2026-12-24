import { createMiddleware } from 'hono/factory';
import type { SignInMethods } from '#shared/config/sign-in-methods';
import { toHttpError } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';

export const passwordSignIn = ({ password }: SignInMethods) =>
    createMiddleware<AppEnv>(async (c, next) => {
        if (!password) {
            return toHttpError(c, { code: 'conflict', message: 'This server has no passwords.' });
        }
        await next();
    });
