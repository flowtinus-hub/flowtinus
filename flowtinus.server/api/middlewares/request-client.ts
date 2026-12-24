import type { BlockList } from 'node:net';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import type { AppEnv } from '../app-env';
import { clientAddress } from '../client-address';

const BROWSER_MAX = 500;

export const requestClient = (proxies: BlockList) =>
    createMiddleware<AppEnv>(async (c, next) => {
        c.set('client', { address: clientAddress(c, proxies), browser: c.req.header('user-agent')?.slice(0, BROWSER_MAX) ?? null });
        await next();
    });

export const requestContext =
    (now: () => Date) =>
    (c: Context<AppEnv>): RequestContext => ({ client: c.get('client'), now: now() });
