import { Hono } from 'hono';
import type { GitOptions } from '#features/git/git-config';
import { CreateTopologyHandler, GetGitConfigHandler, GetTopologyHandler, GetTurnOnPlanHandler, GetGitStatusHandler, ReconcileHandler, RemoveGitConfigHandler, RenewHookTokenHandler, SaveGitConfigHandler, TestGitAccessHandler, TurnGitOnHandler } from '#features/git/git-handlers';
import { GetCurrentBranchHandler, SetCurrentBranchHandler } from '#features/git/current-branch';
import { ListBranchesHandler } from '#features/git/branches';
import { OpenPullRequestHandler } from '#features/git/pull-request';
import { CreateHotfixHandler } from '#features/git/hotfix';
import { GetFileDiffHandler } from '#features/git/file-diff';
import { GetEnvironmentsHandler } from '#features/git/environments';
import { GetCommitGraphHandler, GetPreflightHandler, GetRepairPreflightHandler, OpenPromotionHandler, OpenRepairHandler } from '#features/git/promotions';
import { GetBackportPreflightHandler, OpenBackportHandler } from '#features/git/backports';
import { ListArrivedDisabledHandler } from '#features/git/arrived-disabled';
import { DeleteArchivedConnectionHandler, ListArchivedConnectionsHandler } from '#features/git/archived-connections';
import { CommitChangesHandler, CreateBranchHandler, DiscardChangesHandler, GetChangesHandler, GetConflictHandler, GetUpdateHandler, ResolveConflictHandler, UpdateBranchHandler } from '#features/git/working-copy-handlers';
import { toHttpResult } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';
import { gitOffOnLocalServer } from '../middlewares/local-server';
import { jsonBody } from './request-input';

const OFF = {
    TURN: 'turning git on or off',
    REMOTE: 'a remote',
    TOPOLOGY: 'the topology (flowtinus/config) and its environments',
    HOOK: 'the git webhook',
    PROMOTION: 'promotion',
    REPAIR: 'repair',
    BACKPORT: 'backport',
    HOTFIX: 'hotfix',
    COMMIT: 'committing',
    PULL: 'a pull request',
    BRANCH: 'a branch of the editor (create it, switch to it, update it)',
    WORKING_COPY: 'the working copy (its changes, discard and conflicts)',
};

export function gitRoutes(options: GitOptions) {
    return new Hono<AppEnv>()
        .get('/', async c => toHttpResult(c, await new GetGitConfigHandler().handle({}, c.get('useCase'))))
        .put('/', gitOffOnLocalServer(OFF.TURN), async c =>
            toHttpResult(c, await new SaveGitConfigHandler(options).handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/test', gitOffOnLocalServer(OFF.REMOTE), async c =>
            toHttpResult(c, await new TestGitAccessHandler(options).handle(await jsonBody(c), c.get('useCase'))),
        )
        .get('/topology', gitOffOnLocalServer(OFF.TOPOLOGY), async c =>
            toHttpResult(c, await new GetTopologyHandler(options).handle({}, c.get('useCase'))),
        )
        .post('/topology', gitOffOnLocalServer(OFF.TOPOLOGY), async c =>
            toHttpResult(c, await new CreateTopologyHandler(options).handle(await jsonBody(c), c.get('useCase')), 201),
        )
        .get('/on', gitOffOnLocalServer(OFF.TURN), async c =>
            toHttpResult(c, await new GetTurnOnPlanHandler(options).handle({}, c.get('useCase'))),
        )
        .post('/on', gitOffOnLocalServer(OFF.TURN), async c =>
            toHttpResult(c, await new TurnGitOnHandler(options).handle(await jsonBody(c), c.get('useCase'))),
        )
        .get('/status', async c => toHttpResult(c, await new GetGitStatusHandler().handle({}, c.get('useCase'))))
        .get('/environments', gitOffOnLocalServer(OFF.TOPOLOGY), async c =>
            toHttpResult(c, await new GetEnvironmentsHandler(options).handle({}, c.get('useCase'))),
        )
        .get('/archived-connections', async c => toHttpResult(c, await new ListArchivedConnectionsHandler().handle({}, c.get('useCase'))))
        .delete('/archived-connections/:id', async c =>
            toHttpResult(c, await new DeleteArchivedConnectionHandler().handle({ id: c.req.param('id') }, c.get('useCase'))),
        )
        .get('/promotions/graph', gitOffOnLocalServer(OFF.PROMOTION), async c =>
            toHttpResult(c, await new GetCommitGraphHandler(options).handle(c.req.query(), c.get('useCase'))),
        )
        .get('/promotions/preflight', gitOffOnLocalServer(OFF.PROMOTION), async c =>
            toHttpResult(c, await new GetPreflightHandler(options).handle(c.req.query(), c.get('useCase'))),
        )
        .post('/promotions', gitOffOnLocalServer(OFF.PROMOTION), async c =>
            toHttpResult(c, await new OpenPromotionHandler(options).handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/promotions/:id/repair', gitOffOnLocalServer(OFF.REPAIR), async c =>
            toHttpResult(c, await new OpenRepairHandler(options).handle({ id: c.req.param('id') }, c.get('useCase'))),
        )
        .get('/repairs/preflight', gitOffOnLocalServer(OFF.REPAIR), async c =>
            toHttpResult(c, await new GetRepairPreflightHandler().handle(c.req.query(), c.get('useCase'))),
        )
        .get('/backports/preflight', gitOffOnLocalServer(OFF.BACKPORT), async c =>
            toHttpResult(c, await new GetBackportPreflightHandler(options).handle(c.req.query(), c.get('useCase'))),
        )
        .post('/backports', gitOffOnLocalServer(OFF.BACKPORT), async c =>
            toHttpResult(c, await new OpenBackportHandler(options).handle(await jsonBody(c), c.get('useCase'))),
        )
        .get('/arrived-disabled', async c => toHttpResult(c, await new ListArrivedDisabledHandler().handle({}, c.get('useCase'))))
        .get('/branches', async c => toHttpResult(c, await new ListBranchesHandler(options).handle({}, c.get('useCase'))))
        .post('/branches', gitOffOnLocalServer(OFF.BRANCH), async c =>
            toHttpResult(c, await new CreateBranchHandler().handle(await jsonBody(c), c.get('useCase')), 201),
        )
        .post('/hotfix', gitOffOnLocalServer(OFF.HOTFIX), async c =>
            toHttpResult(c, await new CreateHotfixHandler().handle(await jsonBody(c), c.get('useCase')), 201),
        )
        .get('/current-branch', async c => toHttpResult(c, await new GetCurrentBranchHandler().handle({}, c.get('useCase'))))
        .put('/current-branch', gitOffOnLocalServer(OFF.BRANCH), async c =>
            toHttpResult(c, await new SetCurrentBranchHandler().handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/hook-token', gitOffOnLocalServer(OFF.HOOK), async c =>
            toHttpResult(c, await new RenewHookTokenHandler().handle({}, c.get('useCase'))),
        )
        .get('/changes', gitOffOnLocalServer(OFF.WORKING_COPY), async c =>
            toHttpResult(c, await new GetChangesHandler().handle({}, c.get('useCase'))),
        )
        .get('/diff', async c => toHttpResult(c, await new GetFileDiffHandler().handle({ path: c.req.query('path') }, c.get('useCase'))))
        .post('/commit', gitOffOnLocalServer(OFF.COMMIT), async c =>
            toHttpResult(c, await new CommitChangesHandler().handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/discard', gitOffOnLocalServer(OFF.WORKING_COPY), async c =>
            toHttpResult(c, await new DiscardChangesHandler().handle(await jsonBody(c), c.get('useCase'))),
        )
        .get('/update', gitOffOnLocalServer(OFF.BRANCH), async c =>
            toHttpResult(c, await new GetUpdateHandler().handle({}, c.get('useCase'))),
        )
        .post('/update', gitOffOnLocalServer(OFF.BRANCH), async c =>
            toHttpResult(c, await new UpdateBranchHandler().handle({}, c.get('useCase'))),
        )
        .get('/conflict', gitOffOnLocalServer(OFF.WORKING_COPY), async c =>
            toHttpResult(c, await new GetConflictHandler().handle({ path: c.req.query('path') }, c.get('useCase'))),
        )
        .post('/conflict', gitOffOnLocalServer(OFF.WORKING_COPY), async c =>
            toHttpResult(c, await new ResolveConflictHandler().handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/pull-request', gitOffOnLocalServer(OFF.PULL), async c =>
            toHttpResult(c, await new OpenPullRequestHandler().handle(await jsonBody(c), c.get('useCase'))),
        )
        .post('/reconcile', gitOffOnLocalServer(OFF.REMOTE), async c =>
            toHttpResult(c, await new ReconcileHandler(options).handle({}, c.get('useCase'))),
        )
        .delete('/', gitOffOnLocalServer(OFF.TURN), async c =>
            toHttpResult(c, await new RemoveGitConfigHandler().handle({}, c.get('useCase'))),
        );
}
