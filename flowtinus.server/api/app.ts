import { Hono } from 'hono';
import type { Keyring } from '#shared/crypto/keyring';
import type { Database } from '#shared/database/database';
import type { Logger } from '#shared/logging/logger';
import type { AppEnv } from './app-env';
import { accessLog, loggedPath } from './middlewares/access-log';
import { localCallersOnly } from './middlewares/local-server';
import { ownOriginOnWrites } from './middlewares/own-origin';
import { requestClient } from './middlewares/request-client';
import { sessionAuth } from './middlewares/session-auth';
import { recentAuthentication } from './middlewares/recent-authentication';
import { adminRoutes } from './routes/admin.routes';
import { authRoutes } from './routes/auth.routes';
import { profileRoutes } from './routes/profile.routes';
import { sessionRoutes } from './routes/session.routes';
import { oidcAdapters } from '#features/authentication/oidc';
import { SESSION_LIMITS, type SessionConfig, type SessionLimits } from '#shared/config/session-limits';
import { PASSWORD_ONLY, type SignInMethods } from '#shared/config/sign-in-methods';
import { proxyList } from '#shared/config/trusted-proxies';
import { flowsRoutes, runsRoutes, schedulesRoutes, webhooksRoutes } from './routes/flows.routes';
import { callWebhook } from '#features/webhooks/call-webhook';
import { foldersRoutes } from './routes/folders.routes';
import { projectResourcesRoutes } from './routes/project-resources.routes';
import { projectsRoutes } from './routes/projects.routes';
import { ListSupervisorsHandler } from '#features/supervisors/list-supervisors/list-supervisors-handler';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import { streamSSE } from 'hono/streaming';
import { membershipsOf } from '#features/workspaces/memberships';
import { sameMemberships, STREAM_CHECK_MS, untilAccessEnds } from './stream-access';
import { mcpRoute, type McpRouteOptions } from './routes/mcp.routes';
import { workspaceContext } from './middlewares/workspace-context';
import { workspaceRoutes } from './routes/workspaces.routes';
import { tokensRoutes } from './routes/tokens.routes';
import { gitRoutes } from './routes/git.routes';
import { gitOptions, isGitOn, type GitOptions } from '#features/git/git-config';
import { hookWorkspace } from '#features/git/git-hook';
import { GitPoller } from '#features/git/git-poller';
import { DiskPoller } from '#features/git/disk-poller';
import { isLocalServer, localClone, refuseOnLocalServer } from '#features/git/local-server';
import { UseCaseFailure } from '#shared/use-cases/use-case-failure';
import { jsonBody } from './routes/request-input';
import { CreateWorkspaceHandler, GetMeHandler, ListWorkspacesHandler } from '#features/workspaces/workspaces-handlers';

export const WORKERS_CHECK_MS = 2000;

export type AppOptions = McpRouteOptions & {
    git?: Partial<GitOptions>;
    session?: SessionLimits;
    signIn?: SignInMethods;
    trustedProxies?: readonly string[];
    now?: () => Date;
    streamCheckMs?: number;
};

export function createApp(db: Database, environment: string, keyring?: Keyring, logger?: Logger, options: AppOptions = {}) {
    const {
        git,
        session = SESSION_LIMITS,
        signIn = PASSWORD_ONLY,
        trustedProxies = [],
        now = () => new Date(),
        streamCheckMs = STREAM_CHECK_MS,
        ...mcp
    } = options;
    const app = new Hono<AppEnv>();
    if (logger) {
        app.use('*', accessLog(logger));
    }

    const gitConfig = gitOptions(environment, git);
    if (isLocalServer(gitConfig)) {
        app.use('*', localCallersOnly());
    }
    app.use('*', requestClient(proxyList(trustedProxies)));

    // a webhook's address, called by other systems: outside the editor's api (no user), its token says who may call
    app.all('/wh/:id', async c => {
        const answer = await callWebhook(db, {
            id: c.req.param('id'),
            method: c.req.method,
            authorization: c.req.header('authorization'),
            query: c.req.query(),
            body: c.req.method === 'POST' ? await c.req.text() : undefined,
        });
        return c.json(answer.body, answer.status as 200);
    });

    // the MCP (Streamable HTTP, stateless) for agents: outside the editor's api too, a personal access token says who calls
    const gitPoller = new GitPoller(db, gitConfig, keyring, logger);
    const diskPoller = gitConfig.localRepo ? new DiskPoller(db, gitConfig, gitConfig.localRepo, keyring, logger) : null;

    app.get('/health', c => c.json({ ok: true, environment, ...(gitConfig.localRepo ? localClone(gitConfig.localRepo) : {}) }));

    // the workspace's git webhook, for the git provider: its token says who may call; the payload is ignored
    app.post('/git/hook/:workspace/:token', async c => {
        const local = refuseOnLocalServer(gitConfig, 'the git webhook');
        if (local && !local.ok) {
            return toHttpError(c, local.error);
        }
        const workspaceId = await hookWorkspace(db, c.req.param('workspace'), c.req.param('token'));
        if (!workspaceId) {
            return c.json({ error: { code: 'forbidden', message: 'Unknown workspace or token.' } }, 401);
        }
        if (!(await isGitOn(db, workspaceId))) {
            return c.json({ error: { code: 'conflict', message: 'Git is off in this workspace.' } }, 409);
        }
        return c.json({ status: gitPoller.bringForward(workspaceId) }, 202);
    });
    app.all('/mcp', ...mcpRoute(db, keyring, mcp, gitConfig));

    const local = isLocalServer(gitConfig);
    if (!local) {
        app.use('*', ownOriginOnWrites(mcp.editorUrl));
    }
    const sessions: SessionConfig = { limits: session, now, methods: signIn };
    const adapters = oidcAdapters(signIn.providers, mcp.editorUrl, logger);
    app.route('/auth', authRoutes(db, { ...sessions, local, editorUrl: mcp.editorUrl, adapters }));
    app.use('*', sessionAuth({ db, keyring, git: gitConfig }, sessions));
    const recent = recentAuthentication(now, local);
    app.route('/auth', sessionRoutes({ ...sessions, recent, adapters }));
    app.get('/me', async c => toHttpResult(c, await new GetMeHandler().handle({}, c.get('useCase'))));
    app.get('/workspaces', async c => toHttpResult(c, await new ListWorkspacesHandler().handle(c.req.query(), c.get('useCase'))));
    app.post('/workspaces', async c =>
        toHttpResult(c, await new CreateWorkspaceHandler().handle(await jsonBody(c), c.get('useCase')), 201),
    );
    app.route('/runs', runsRoutes(streamCheckMs));
    app.route('/tokens', tokensRoutes(recent));
    app.route('/profile', profileRoutes(local));
    app.route('/admin', adminRoutes({ local, now, recent, providers: signIn.providers }));
    app.get('/workers', async c => toHttpResult(c, await new ListSupervisorsHandler(environment).handle({}, c.get('useCase'))));
    // the same, live (SSE): "workers" with all of it when it opens and whenever it changes (looked at every WORKERS_CHECK_MS;
    // the supervisors' heartbeats change it every few seconds, so it also says the stream is alive)
    app.get('/workers/events', async c => {
        const memberships = await membershipsOf(db, c.get('useCase').userId);
        return streamSSE(c, async stream => {
            let open = true;
            stream.onAbort(() => {
                open = false;
            });
            const send = async () => {
                let last = '';
                while (open) {
                    const result = await new ListSupervisorsHandler(environment).handle({}, c.get('useCase'));
                    const data = result.ok ? JSON.stringify(result.value) : '';
                    if (open && data && data !== last) {
                        last = data;
                        await stream.writeSSE({ event: 'workers', data });
                    } else if (open) {
                        await stream.writeSSE({ event: 'ping', data: '{}' });
                    }

                    await stream.sleep(WORKERS_CHECK_MS);
                }
            };
            await Promise.race([send(), untilAccessEnds(stream, streamCheckMs, sameMemberships(c, memberships))]);
            open = false;
        });
    });
    const workspace = new Hono<AppEnv>();
    workspace.use('*', workspaceContext());
    workspace.route('/', workspaceRoutes());
    workspace.route('/projects', projectsRoutes());
    workspace.route('/folders', foldersRoutes());
    workspace.route('/flows', flowsRoutes());
    workspace.route('/schedules', schedulesRoutes());
    workspace.route('/webhooks', webhooksRoutes());
    workspace.route('/', projectResourcesRoutes());
    workspace.route('/git', gitRoutes(gitConfig));
    app.route('/w/:workspace', workspace);

    app.onError((error, c) => {
        if (error instanceof UseCaseFailure) {
            return toHttpError(c, error.error);
        }

        if (logger) {
            const path = loggedPath(c);
            logger.error(`Unexpected error on ${c.req.method} ${path}`, { method: c.req.method, path, error });
        } else {
            console.error(error);
        }

        return c.json({ error: { code: 'internal', message: 'Unexpected error.' } }, 500);
    });

    return Object.assign(app, { gitPoller, diskPoller });
}
