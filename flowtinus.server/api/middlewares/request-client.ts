import type { BlockList } from 'node:net';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app-env';
import { clientAddress } from '../client-address';

const BROWSER_MAX = 500;

export const requestClient = (proxies: BlockList) =>
    createMiddleware<AppEnv>(async (c, next) => {
        c.set('client', { address: clientAddress(c, proxies), browser: c.req.header('user-agent')?.slice(0, BROWSER_MAX) ?? null });
        await next();
    });
