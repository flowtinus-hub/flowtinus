import { Hono } from 'hono';
import { ListEventsHandler } from '#features/audit/list-events-handler';
import { toHttpResult } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';
import { noneOnLocalServer } from '../middlewares/local-server';

export function adminRoutes(local: boolean) {
    return new Hono<AppEnv>()
        .use('*', noneOnLocalServer(local, 'administration'))
        .get('/audit', async c => toHttpResult(c, await new ListEventsHandler().handle(c.req.query(), c.get('useCase'))));
}
