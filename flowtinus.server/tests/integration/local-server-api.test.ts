import { postSetup, postSignIn, signedIn } from '../helpers/signed-in';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANA, insertMember, insertWorkspace, workspaceHandleOf, wsPath } from '../helpers/workspaces';
import { openDatabase, type Database } from '#shared/database/database';
import { DEV_PAT, SEEDED_ADMIN, seedLocal } from '#shared/database/seed-dev';
import { UseCaseFailure } from '#shared/use-cases/use-case-failure';
import { adapterOf } from '#features/git/adapter-status';
import { gitOptions } from '#features/git/git-config';
import { EXTENSION_CONTRACT_VERSION, workspaceToYaml } from '@flowtinus/core';
import { git } from '../helpers/git-repos';
import { pngOf } from '../helpers/photos';
import { createApp } from '../../api/app';

setDefaultTimeout(30_000);

const OFF: [method: string, path: string, body?: unknown][] = [
    ['PUT', '/git', { repository: 'https://example.com/flows.git', tokenSecret: 'git-token', environment: 'DEV' }],
    ['DELETE', '/git'],
    ['POST', '/git/test', { repository: 'https://example.com/flows.git', tokenSecret: 'git-token', environment: 'DEV' }],
    ['GET', '/git/on'],
    ['POST', '/git/on', { createBranch: true }],
    ['GET', '/git/topology'],
    ['POST', '/git/topology', { confirm: true }],
    ['GET', '/git/environments'],
    ['POST', '/git/reconcile'],
    ['POST', '/git/hook-token'],
    ['GET', '/git/promotions/graph?from=DEV&to=QA'],
    ['GET', '/git/promotions/preflight?from=DEV&to=QA'],
    ['POST', '/git/promotions', { from: 'DEV', to: 'QA' }],
    ['POST', `/git/promotions/${crypto.randomUUID()}/repair`],
    ['GET', `/git/repairs/preflight?id=${crypto.randomUUID()}`],
    ['GET', '/git/backports/preflight?from=PROD&to=DEV'],
    ['POST', '/git/backports', { from: 'PROD', to: 'DEV' }],
    ['POST', '/git/hotfix', { name: 'fix' }],
    ['POST', '/git/commit', { message: 'Work', paths: [] }],
    ['POST', '/git/pull-request', { title: 'Work' }],
    ['POST', '/git/branches', { name: 'work' }],
    ['PUT', '/git/current-branch', { branch: 'work' }],
    ['GET', '/git/changes'],
    ['POST', '/git/discard', { paths: [] }],
    ['GET', '/git/update'],
    ['POST', '/git/update'],
    ['GET', '/git/conflict?path=a'],
    ['POST', '/git/conflict', { path: 'a', text: '' }],
    ['GET', `/flows/${crypto.randomUUID()}/versions/${crypto.randomUUID()}/emergency-rollback`],
    ['POST', `/flows/${crypto.randomUUID()}/versions/${crypto.randomUUID()}/emergency-rollback`],
    ['DELETE', `/flows/${crypto.randomUUID()}/emergency-rollback`],
    ['POST', `/flows/${crypto.randomUUID()}/emergency-rollback/match-git`],
];

describe('a local server: LOCAL reported, the git section read-only, and what belongs to a remote off', () => {
    let db: Database;
    let dir: string;
    let local: ReturnType<typeof createApp>;
    let remote: ReturnType<typeof createApp>;
    const workspaceId = crypto.randomUUID();

    const call = (app: ReturnType<typeof createApp>) => async (method: string, path: string, body?: unknown) => {
        const response = await app.request(wsPath(workspaceId, path), {
            method,
            headers: { ...(app === remote ? await signedIn(db, ANA) : {}), 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as any };
    };

    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), 'flowtinus-local-'));
        const repo = join(dir, 'flows');
        for (const handle of ['sales', 'billing']) {
            mkdirSync(join(repo, handle), { recursive: true });
            writeFileSync(join(repo, handle, 'workspace.yaml'), workspaceToYaml());
        }
        git(repo, 'init', '--quiet', '--initial-branch=main');
        git(repo, 'add', '.');
        git(repo, '-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', 'commit', '--quiet', '-m', 'v1');
        db = await openDatabase('memory://');
        await insertWorkspace(db, workspaceId);
        await seedLocal(db);
        await insertMember(db, workspaceId, { id: SEEDED_ADMIN.id });
        local = createApp(db, 'LOCAL', undefined, undefined, { git: { clonesDir: join(dir, 'clones'), localRepo: join(dir, 'flows') } });
        remote = createApp(db, 'DEV', undefined, undefined, { git: { clonesDir: join(dir, 'clones') } });
    });
    afterAll(async () => {
        await db.close();
        await rm(dir, { recursive: true, force: true });
    });

    test('LOCAL on /health and the workers page', async () => {
        expect((await (await local.request('/health')).json()) as any).toMatchObject({ ok: true, environment: 'LOCAL' });
        expect((await call(local)('GET', '/workers')).body.environment).toBe('LOCAL');
    });

    test('/health reports the contract version and the clone it serves: its workspaces, branch and commit', async () => {
        const repo = join(dir, 'flows');
        const commit = git(repo, 'rev-parse', 'HEAD');
        expect(await (await local.request('/health')).json()).toEqual({
            ok: true,
            environment: 'LOCAL',
            contract: EXTENSION_CONTRACT_VERSION,
            workspaces: ['billing', 'sales'],
            branch: 'main',
            commit,
        });

        git(repo, 'checkout', '--quiet', '--detach');
        try {
            expect(await (await local.request('/health')).json()).toMatchObject({ branch: null, commit });
        } finally {
            git(repo, 'checkout', '--quiet', 'main');
        }
    });

    test('/health counts a workspace by its workspace.yaml on the disk: one deleted from the working tree is gone', async () => {
        const repo = join(dir, 'flows');
        rmSync(join(repo, 'billing', 'workspace.yaml'));
        try {
            expect(await (await local.request('/health')).json()).toMatchObject({ workspaces: ['sales'] });
        } finally {
            git(repo, 'checkout', '--quiet', '--', 'billing/workspace.yaml');
        }
    });

    test('/health still answers when the clone cannot be read, with no workspace', async () => {
        const lost = createApp(db, 'LOCAL', undefined, undefined, {
            git: { clonesDir: join(dir, 'clones'), localRepo: join(dir, 'gone') },
        });
        const response = await lost.request('/health');
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            ok: true,
            environment: 'LOCAL',
            contract: EXTENSION_CONTRACT_VERSION,
            workspaces: [],
            branch: null,
            commit: null,
        });
    });

    test('a server that is not local reports no clone', async () => {
        expect(await (await remote.request('/health')).json()).toEqual({ ok: true, environment: 'DEV' });
    });

    test("the workspace's git section shows the local mode, read-only; elsewhere it does not", async () => {
        expect((await call(local)('GET', '/git')).body).toEqual({ config: null, on: false, local: { repository: join(dir, 'flows') } });
        expect((await call(remote)('GET', '/git')).body).toEqual({ config: null, on: false });
    });

    test.each(OFF)('%s %s is refused with a reason', async (method, path, body) => {
        const answer = await call(local)(method, path, body);
        expect(answer.status).toBe(409);
        expect(answer.body.error.message).toContain('local server');
    });

    test('the same calls on a server that is not local are not refused for it', async () => {
        for (const [method, path, body] of OFF) {
            const answer = await call(remote)(method, path, body);
            expect(answer.body?.error?.message ?? '').not.toContain('local server');
        }
    });

    test("the provider's adapter is refused, even to a git config the server was handed", async () => {
        const ctx = {
            db,
            workspaceId,
            userId: ANA,
            git: gitOptions('LOCAL', { clonesDir: join(dir, 'clones'), localRepo: join(dir, 'flows') }),
        };
        const config = { repository: 'https://github.com/acme/flows.git', tokenSecret: 'git-token', environment: 'DEV' };
        const refused = await adapterOf(ctx, config).catch((e: unknown) => e);
        expect(refused).toBeInstanceOf(UseCaseFailure);
        expect((refused as UseCaseFailure).error).toMatchObject({ code: 'conflict', message: expect.stringContaining('local server') });
    });

    describe('who calls it', () => {
        const me = (headers: Record<string, string> = {}, url = '/me') => local.request(url, { headers });
        const mcp = (headers: Record<string, string>) =>
            local.request('/mcp', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            });

        test('is its seeded admin, whatever the headers say', async () => {
            const claims: Record<string, string>[] = [{}, { 'x-user-id': ANA }, { 'x-user-id': 'nobody' }];
            for (const headers of claims) {
                const answer = await me(headers);
                expect(answer.status).toBe(200);
                expect(((await answer.json()) as any).id).toBe(SEEDED_ADMIN.id);
            }
        });

        test('has no sign-in and no sign-out', async () => {
            const origin = 'http://localhost:5180';
            const signOut = await local.request('/auth/sign-out', { method: 'POST', headers: { origin } });
            for (const answer of [await postSignIn(local, { email: 'dev@example.com', password: 'any' }, { origin }), signOut]) {
                expect(answer.status).toBe(409);
                expect(answer.headers.get('set-cookie')).toBeNull();
            }
        });

        test('has no sessions, and makes a token with no reauthentication', async () => {
            const headers = { origin: 'http://localhost:5180', 'content-type': 'application/json' };
            for (const [method, path] of [
                ['GET', '/auth/sessions'],
                ['GET', '/auth/sessions/current'],
                ['POST', '/auth/sessions/end-others'],
                ['POST', '/auth/reauthenticate'],
                ['PUT', '/auth/password'],
            ] as const) {
                expect((await local.request(path, { method, headers })).status, path).toBe(409);
            }
            const body = JSON.stringify({ name: 'agent', scopes: ['flows:read'] });
            expect((await local.request('/tokens', { method: 'POST', headers, body })).status).toBe(201);
        });

        test('has no profile to change', async () => {
            const headers = { origin: 'http://localhost:5180', 'content-type': 'application/json' };
            const before = await (await me({})).json();
            for (const [method, path, body] of [
                ['PATCH', '/profile', '{"name":"Ana"}'],
                ['PUT', '/profile/photo', pngOf()],
                ['DELETE', '/profile/photo', undefined],
                ['GET', `/profile/photos/${SEEDED_ADMIN.id}`, undefined],
            ] as const) {
                const answer = await local.request(path, { method, headers, body });
                expect(answer.status, `${method} ${path}`).toBe(409);
                expect(((await answer.json()) as any).error.message).toContain('This is a local server');
            }
            expect(await (await me({})).json()).toEqual(before);
        });

        test('has no setup and no audit, though its caller is a server admin', async () => {
            const origin = 'http://localhost:5180';
            const fields = { code: 'any', name: 'Root', email: 'root@example.com', password: 'correct horse battery' };
            for (const answer of [
                await local.request('/auth/setup'),
                await postSetup(local, fields, { origin }),
                await local.request('/admin/audit'),
            ]) {
                expect(answer.status).toBe(409);
                expect(((await answer.json()) as any).error.message).toContain('This is a local server');
            }
        });

        test('has no users to manage, no workspaces to enter and no links', async () => {
            const headers = { origin: 'http://localhost:5180', 'content-type': 'application/json' };
            const user = `/admin/users/${SEEDED_ADMIN.id}`;
            const body = JSON.stringify({ name: 'Ana', email: 'ana@example.com', token: 'any', password: 'correct horse battery' });
            for (const [method, path] of [
                ['GET', '/admin/users'],
                ['POST', '/admin/users'],
                ['POST', `${user}/invitation`],
                ['DELETE', `${user}/invitation`],
                ['PUT', `${user}/email`],
                ['POST', `${user}/recovery`],
                ['GET', `${user}/deactivation`],
                ['POST', `${user}/deactivate`],
                ['POST', `${user}/reactivate`],
                ['PUT', `${user}/server-admin`],
                ['GET', '/admin/workspaces'],
                ['POST', `/admin/workspaces/${workspaceId}/enter`],
                ['POST', '/auth/invitation/read'],
                ['POST', '/auth/invitation'],
                ['POST', '/auth/recovery/read'],
                ['POST', '/auth/recovery'],
                ['GET', '/auth/methods'],
                ['POST', '/auth/oidc/any/start'],
                ['GET', '/auth/oidc/any/return'],
            ] as const) {
                const answer = await local.request(path, { method, headers, body: method === 'GET' ? undefined : body });
                expect(answer.status, path).toBe(409);
                expect(((await answer.json()) as any).error.message, path).toContain('This is a local server');
            }
        });

        test('comes by a local name, on any port', async () => {
            for (const host of ['localhost:5190', 'localhost:5180', 'LOCALHOST', '127.0.0.1:5190', '[::1]:5190', 'app.localhost']) {
                expect((await me({ host })).status, host).toBe(200);
            }
            for (const host of ['evil.example.com', 'localhost.evil.example.com:5190', '192.168.0.10:5190', '127.0.0.1.nip.io', '@', '']) {
                const answer = await me({ host });
                expect(answer.status, host).toBe(403);
                expect(((await answer.json()) as any).error.code).toBe('forbidden');
            }
            expect((await me({}, 'http://evil.example.com/me')).status).toBe(403);
        });

        test('is no page of another site', async () => {
            for (const origin of ['http://localhost:5180', 'http://127.0.0.1:5180', 'https://localhost']) {
                expect((await me({ origin })).status, origin).toBe(200);
            }
            for (const origin of ['https://evil.example.com', 'http://localhost.evil.example.com', 'null']) {
                expect((await me({ origin })).status, origin).toBe(403);
            }
        });

        test('is refused the same on every route: /health, a write, a webhook, the MCP', async () => {
            const headers = { origin: 'https://evil.example.com' };
            expect((await local.request('/health', { headers })).status).toBe(403);
            expect((await local.request('/workspaces', { method: 'POST', headers, body: '{}' })).status).toBe(403);
            expect((await local.request(`/wh/${crypto.randomUUID()}`, { method: 'POST', headers })).status).toBe(403);
            expect((await mcp({ ...headers, authorization: `Bearer ${DEV_PAT}` })).status).toBe(403);
        });

        test('still needs a token for the MCP', async () => {
            expect((await mcp({})).status).toBe(401);
            expect((await mcp({ authorization: `Bearer ${DEV_PAT}` })).status).toBe(200);
        });

        test('elsewhere the name it is reached by does not matter', async () => {
            expect((await remote.request('/health', { headers: { host: 'flows.example.com' } })).status).toBe(200);
        });
    });

    test('the git webhook is refused', async () => {
        const answer = await local.request(`/git/hook/${workspaceHandleOf(workspaceId)}/any-token`, { method: 'POST' });
        expect(answer.status).toBe(409);
        expect(((await answer.json()) as any).error.message).toContain('local server');
    });
});
