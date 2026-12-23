import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { ListEventsHandler } from '#features/audit/list-events-handler';
import { cancelInvitation, changeEmail, deactivateUser, inviteUser, listUsers, makeRecoveryLink, previewDeactivation, reactivateUser, resendInvitation, setProviderEmail, setServerAdmin } from '#features/users/manage-users';
import type { AdminRequest } from '#features/users/server-admin';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import { enterWorkspace, listServerWorkspaces } from '#features/workspaces/server-workspaces';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import type { UseCaseResult } from '#shared/use-cases/use-case-result';
import { validate } from '#shared/use-cases/validate';
import type { AppEnv } from '../app-env';
import { noneOnLocalServer } from '../middlewares/local-server';
import type { recentAuthentication } from '../middlewares/recent-authentication';
import { jsonBody } from './request-input';

export type AdminRoutesOptions = {
    local: boolean;
    now: () => Date;
    recent: ReturnType<typeof recentAuthentication>;
    providers: OidcProvider[];
};

const Id = z.object({ id: z.uuid('Invalid') });

export function adminRoutes({ local, now, recent, providers }: AdminRoutesOptions) {
    const adminOf = (c: Context<AppEnv>): AdminRequest => {
        const { db, userId } = c.get('useCase');
        return { db, userId, client: c.get('client'), now: now() };
    };
    const onId =
        <T>(work: (admin: AdminRequest, id: string, body: unknown) => Promise<UseCaseResult<T>>) =>
        async (c: Context<AppEnv>) => {
            const parsed = validate(Id, { id: c.req.param('id') });
            return parsed.ok ? toHttpResult(c, await work(adminOf(c), parsed.value.id, await jsonBody(c))) : toHttpError(c, parsed.error);
        };
    return new Hono<AppEnv>()
        .use('*', noneOnLocalServer(local, 'administration'))
        .get('/audit', async c => toHttpResult(c, await new ListEventsHandler().handle(c.req.query(), c.get('useCase'))))
        .get('/users', async c => toHttpResult(c, await listUsers(adminOf(c), c.req.query())))
        .post('/users', async c => toHttpResult(c, await inviteUser(adminOf(c), await jsonBody(c)), 201))
        .post('/users/:id/invitation', onId(resendInvitation))
        .delete('/users/:id/invitation', onId(cancelInvitation))
        .put(
            '/users/:id/invitation/provider-email',
            onId((admin, id, body) => setProviderEmail(admin, id, body, providers)),
        )
        .put('/users/:id/email', recent, onId(changeEmail))
        .post('/users/:id/recovery', recent, onId(makeRecoveryLink))
        .get('/users/:id/deactivation', onId(previewDeactivation))
        .post('/users/:id/deactivate', recent, onId(deactivateUser))
        .post('/users/:id/reactivate', recent, onId(reactivateUser))
        .put('/users/:id/server-admin', recent, onId(setServerAdmin))
        .get('/workspaces', async c => toHttpResult(c, await listServerWorkspaces(adminOf(c))))
        .post('/workspaces/:id/enter', recent, onId(enterWorkspace));
}
