import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { IDENTITY_ACTIONS } from '#features/audit/identity-events';
import { startAuditRetention } from '#features/audit/retention';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { ACTION_LABEL } from '../../../flowtinus.editor/src/data/audit/identity-event';
import { createApp } from '../../api/app';
import { cookieOf, postSignIn, signedIn } from '../helpers/signed-in';
import { insertMember, insertUser, insertWorkspace, workspaceHandleOf } from '../helpers/workspaces';

const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'another horse, another battery';
const DAY = 24 * 60 * 60 * 1000;
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0';

type Event = {
    at: string;
    action: string;
    category: string;
    result: string;
    actor: { kind: string; id?: string; name?: string; email?: string };
    target: { type: string; id: string; name: string; email?: string } | null;
    workspace: { handle: string; name: string } | null;
    details: Record<string, string>;
    address: string | null;
    browser: string | null;
};
type Page = { items: Event[]; total: number; page: number; pageSize: number; upTo: string | null };

test('every event has its name in the editor', () => {
    expect(Object.keys(ACTION_LABEL).sort()).toEqual([...IDENTITY_ACTIONS].sort());
});

describe('the identity events a server admin reads', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let clock: Date;
    let admin: string;
    let ana: string;
    let anaEmail: string;

    beforeAll(async () => {
        db = await openDatabase('memory://');
    });
    afterAll(() => db.close());
    beforeEach(async () => {
        clock = new Date();
        app = createApp(db, 'DEV', undefined, undefined, { now: () => clock });
        admin = await insertUser(db, 'Root', true);
        ana = await insertUser(db, 'Ana Silva');
        anaEmail = `${ana}@example.com`;
        await setPassword(db, ana, PASSWORD);
        await db.query('DELETE FROM sign_in_attempts');
    });

    const read = async (query = '', userId = admin) => app.request(`/admin/audit${query}`, { headers: await signedIn(db, userId) });
    const events = async (filters: Record<string, string> = {}) => {
        const answer = await read(`?${new URLSearchParams(filters)}`);
        expect(answer.status).toBe(200);
        return (await answer.json()) as Page;
    };
    const about = async (userId: string, filters: Record<string, string> = {}) =>
        (await events({ user: `${userId}@example.com`, ...filters })).items;
    const signIn = (password = PASSWORD, email = anaEmail) =>
        postSignIn(app, { email, password }, { 'user-agent': FIREFOX }, '203.0.113.7');

    const as = (cookie: string, method: string, path: string, body?: unknown) =>
        app.request(path, {
            method,
            headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json', 'user-agent': FIREFOX },
            body: body === undefined ? undefined : JSON.stringify(body),
        });

    describe('are recorded', () => {
        test('for a sign-in, with who, when and from where', async () => {
            await signIn();
            expect(await about(ana)).toEqual([
                {
                    id: expect.any(String),
                    at: clock.toISOString(),
                    action: 'sign-in',
                    category: 'identity',
                    result: 'success',
                    actor: { kind: 'user', id: ana, name: 'Ana Silva', email: anaEmail },
                    target: null,
                    workspace: null,
                    details: { method: 'password' },
                    address: '203.0.113.7',
                    browser: FIREFOX,
                },
            ] as unknown as Event[]);
        });

        test('for a sign-in that failed: against the user it was for, by nobody known', async () => {
            await signIn('not the password');
            expect(await about(ana)).toMatchObject([
                {
                    action: 'sign-in',
                    result: 'failure',
                    actor: { kind: 'unknown' },
                    target: { type: 'user', id: ana },
                    address: '203.0.113.7',
                },
            ]);
        });

        test('for a sign-in with an unknown email, which is not kept: it may be a password typed in the wrong field', async () => {
            clock = new Date('2020-05-01T12:00:00Z');
            await signIn('x', 'my secret password');
            const { items } = await events({ from: '2020-05-01T00:00:00Z', to: '2020-05-02T00:00:00Z' });
            expect(items).toMatchObject([{ action: 'sign-in', result: 'failure', actor: { kind: 'unknown' }, target: null }]);
            expect(JSON.stringify(items)).not.toContain('my secret');
        });

        test('for a wait too many attempts start, once per email and per address, not for each attempt refused', async () => {
            const waits = async (filters: Record<string, string>) => (await events({ action: 'sign-in-wait', ...filters })).items;
            for (let i = 0; i < 9; i++) {
                await signIn('not the password');
            }
            expect(await waits({ user: anaEmail })).toMatchObject([
                {
                    result: 'failure',
                    actor: { kind: 'unknown' },
                    target: { type: 'user', id: ana },
                    details: { counted: 'email' },
                    address: '203.0.113.7',
                },
            ]);
            expect(await about(ana)).toHaveLength(6);
            clock = new Date(clock.getTime() + 61_000);
            await signIn('not the password');
            await signIn('not the password');
            expect(await waits({ user: anaEmail })).toHaveLength(2);

            await db.query('DELETE FROM sign_in_attempts');
            clock = new Date('2018-01-01T00:00:00Z');
            const period = { from: '2018-01-01T00:00:00Z', to: '2018-01-02T00:00:00Z' };
            for (let i = 0; i < 5; i++) {
                await signIn('x', 'my secret password');
            }
            expect(await waits(period)).toMatchObject([{ target: null, details: { counted: 'email' } }]);
            expect(JSON.stringify(await waits(period))).not.toContain('my secret');
            for (let i = 0; i < 27; i++) {
                await signIn('x', `nobody${i}@example.com`);
            }
            expect(await waits(period)).toMatchObject([
                { target: null, details: { counted: 'address' }, address: '203.0.113.7' },
                { details: { counted: 'email' } },
            ]);
        });

        test('for the wait of an address, even when the attempt that starts it is refused for its email', async () => {
            clock = new Date('2017-01-01T00:00:00Z');
            for (let i = 0; i < 5; i++) {
                await signIn('wrong');
            }
            for (let i = 0; i < 24; i++) {
                await signIn('x', `nobody${i}@example.com`);
            }
            expect((await signIn('wrong')).status).toBe(429);
            const { items } = await events({ action: 'sign-in-wait', to: '2017-01-02T00:00:00Z' });
            expect(items.map(e => e.details)).toEqual([{ counted: 'address' }, { counted: 'email' }]);
        });

        test('but no wait for a right password, however many wrong ones came before', async () => {
            for (let i = 0; i < 4; i++) {
                await signIn('wrong');
            }
            expect((await signIn()).status).toBe(200);
            expect(await about(ana, { action: 'sign-in-wait' })).toEqual([]);
        });

        test('for a sign-out, once', async () => {
            const headers = { cookie: cookieOf(await signIn()), origin: 'http://localhost' };
            await app.request('/auth/sign-out', { method: 'POST', headers });
            await app.request('/auth/sign-out', { method: 'POST', headers });
            expect(await about(ana, { action: 'sign-out' })).toMatchObject([{ actor: { id: ana }, result: 'success' }]);
        });

        test('for each session its user ends from another one, and not for one already over', async () => {
            const [mine, second, third] = [cookieOf(await signIn()), cookieOf(await signIn()), cookieOf(await signIn())];
            const { items } = (await (await as(mine, 'GET', '/auth/sessions')).json()) as { items: { id: string; current: boolean }[] };
            const one = `/auth/sessions/${items.find(s => !s.current)!.id}`;
            const ended = { action: 'session-ended', result: 'success', actor: { id: ana }, target: { id: ana }, browser: FIREFOX };
            expect([(await as(mine, 'DELETE', one)).status, (await as(mine, 'DELETE', one)).status]).toEqual([200, 404]);
            expect(await about(ana, { action: 'session-ended' })).toMatchObject([ended]);

            await as(mine, 'POST', '/auth/sessions/end-others');
            await as(mine, 'POST', '/auth/sessions/end-others');
            expect(await about(ana, { action: 'session-ended' })).toMatchObject([ended, ended]);
            expect(await Promise.all([mine, second, third].map(async cookie => (await as(cookie, 'GET', '/me')).status))).toEqual([
                200, 401, 401,
            ]);
        });

        test('for a session another sign-in in the same browser takes the place of', async () => {
            const before = cookieOf(await signIn());
            await setPassword(db, admin, PASSWORD);
            const credentials = { email: `${admin}@example.com`, password: PASSWORD };
            expect((await postSignIn(app, credentials, { cookie: before })).status).toBe(200);
            expect((await as(before, 'GET', '/me')).status).toBe(401);
            expect(await about(ana, { action: 'session-ended' })).toMatchObject([{ actor: { id: admin }, target: { id: ana } }]);
            expect(await about(ana, { action: 'sign-out' })).toEqual([]);
        });

        test('for a changed password and the sessions it ends, and not for one refused', async () => {
            const [mine] = [cookieOf(await signIn()), cookieOf(await signIn())];
            expect((await as(mine, 'PUT', '/auth/password', { password: 'short' })).status).toBe(400);
            expect((await about(ana)).map(e => e.action)).toEqual(['sign-in', 'sign-in']);
            expect((await as(mine, 'PUT', '/auth/password', { password: NEW_PASSWORD })).status).toBe(200);
            const common = { result: 'success', actor: { id: ana }, target: { id: ana }, details: {}, browser: FIREFOX };
            expect((await about(ana)).slice(0, 2)).toMatchObject([
                { action: 'session-ended', ...common },
                { action: 'password-changed', ...common },
            ]);
        });

        test('for a wait that wrong passwords of a reauthentication start', async () => {
            const cookie = cookieOf(await signIn());
            for (let i = 0; i < 5; i++) {
                expect((await as(cookie, 'POST', '/auth/reauthenticate', { password: 'wrong' })).status).toBe(403);
            }
            expect((await as(cookie, 'POST', '/auth/reauthenticate', { password: PASSWORD })).status).toBe(429);
            expect((await about(ana)).map(e => e.action)).toEqual(['sign-in-wait', 'sign-in']);
        });

        test('for a personal access token, created and revoked', async () => {
            const headers = { ...(await signedIn(db, ana)), 'content-type': 'application/json' };
            const made = await app.request('/tokens', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: 'My agent', scopes: ['flows:read'] }),
            });
            const { id } = (await made.json()) as { id: string };
            const revoke = () => app.request(`/tokens/${id}/revoke`, { method: 'POST', headers });
            expect([(await revoke()).status, (await revoke()).status]).toEqual([200, 404]);

            const target = { type: 'token', id, name: 'My agent' };
            const tokens = (await about(ana)).filter(e => e.target?.type === 'token');
            expect(tokens).toMatchObject([
                { action: 'token-revoked', actor: { id: ana }, target },
                { action: 'token-created', actor: { id: ana }, target },
            ]);
        });

        test('for a role in a workspace: given, changed and taken, and not for one that stays the same', async () => {
            const workspaceId = crypto.randomUUID();
            await insertWorkspace(db, workspaceId, 'Acme');
            const boss = await insertMember(db, workspaceId, { name: 'Boss' });
            const members = async (method: string, path: string, body?: unknown) =>
                app.request(`/w/${workspaceHandleOf(workspaceId)}/members${path}`, {
                    method,
                    headers: { ...(await signedIn(db, boss)), 'content-type': 'application/json' },
                    body: body === undefined ? undefined : JSON.stringify(body),
                });
            expect((await members('POST', '', { email: anaEmail, role: 'viewer' })).status).toBe(201);
            expect((await members('PATCH', `/${ana}`, { role: 'viewer' })).status).toBe(200);
            expect((await members('PATCH', `/${ana}`, { role: 'editor' })).status).toBe(200);
            expect((await members('DELETE', `/${ana}`)).status).toBe(200);

            const common = {
                actor: { id: boss },
                target: { type: 'user', id: ana },
                workspace: { handle: workspaceHandleOf(workspaceId), name: 'Acme' },
            };
            const roles = await about(ana, { action: 'workspace-role-changed' });
            expect(roles).toMatchObject([common, common, common]);
            expect(roles.map(e => e.details)).toEqual([{ from: 'editor' }, { from: 'viewer', to: 'editor' }, { to: 'viewer' }]);
        });

        test('for the admin role that comes with a new workspace', async () => {
            const handle = `made-${admin.slice(0, 8)}`;
            await app.request('/workspaces', {
                method: 'POST',
                headers: { ...(await signedIn(db, admin)), 'content-type': 'application/json' },
                body: JSON.stringify({ handle, name: 'Made' }),
            });
            expect(await about(admin, { action: 'workspace-role-changed' })).toMatchObject([
                { actor: { id: admin }, target: { id: admin }, workspace: { handle }, details: { to: 'admin' } },
            ]);
        });

        test('or the change they are of is not made either', async () => {
            const headers = { ...(await signedIn(db, ana)), 'content-type': 'application/json' };
            await db.exec('ALTER TABLE audit_events RENAME TO away');
            const error = spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                const body = JSON.stringify({ name: 'Unrecorded', scopes: ['flows:read'] });
                expect((await app.request('/tokens', { method: 'POST', headers, body })).status).toBe(500);
            } finally {
                error.mockRestore();
                await db.exec('ALTER TABLE away RENAME TO audit_events');
            }
            expect(await (await app.request('/tokens', { headers })).json()).toMatchObject({ items: [] });
        });

        test('or the password stays and no session ends', async () => {
            const [mine, other] = [cookieOf(await signIn()), cookieOf(await signIn())];
            await db.exec('ALTER TABLE audit_events RENAME TO away');
            const error = spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                expect((await as(mine, 'PUT', '/auth/password', { password: NEW_PASSWORD })).status).toBe(500);
                expect((await as(mine, 'POST', '/auth/sessions/end-others')).status).toBe(500);
            } finally {
                error.mockRestore();
                await db.exec('ALTER TABLE away RENAME TO audit_events');
            }
            expect((await as(other, 'GET', '/me')).status).toBe(200);
            expect((await signIn()).status).toBe(200);
        });

        test('with no password, cookie, token or hash of one', async () => {
            const cookie = cookieOf(await signIn());
            await signIn('a wrong password');
            const headers = { cookie, origin: 'http://localhost', 'content-type': 'application/json' };
            const made = await app.request('/tokens', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: 't', scopes: ['flows:read'] }),
            });
            const { token, prefix } = (await made.json()) as { token: string; prefix: string };
            await signIn();
            await as(cookie, 'PUT', '/auth/password', { password: NEW_PASSWORD });
            await app.request('/auth/sign-out', { method: 'POST', headers });

            const kept = JSON.stringify([await db.query('SELECT * FROM audit_events'), await events()], (_, v) =>
                typeof v === 'bigint' ? String(v) : v,
            );
            const hash = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex');
            const value = cookie.split('=')[1]!;
            for (const secret of [PASSWORD, NEW_PASSWORD, 'a wrong password', value, hash(value), token, prefix, hash(token)]) {
                expect(kept).not.toContain(secret);
            }
        });
    });

    describe('are read', () => {
        test('only by a server admin: a workspace admin, an editor and a viewer are refused', async () => {
            const workspaceId = crypto.randomUUID();
            await insertWorkspace(db, workspaceId);
            for (const role of ['admin', 'editor', 'viewer'] as const) {
                const refused = await read('', await insertMember(db, workspaceId, { role }));
                expect(refused.status, role).toBe(403);
                expect(await refused.json(), role).toEqual({
                    error: { code: 'forbidden', message: 'Only a server admin can read the audit.' },
                });
            }
            expect((await app.request('/admin/audit')).status).toBe(401);
            expect((await read()).status).toBe(200);
        });

        test('and changed or deleted by nobody', async () => {
            const [event] = (await events()).items as unknown as { id: string }[];
            const headers = await signedIn(db, admin);
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                for (const path of ['/admin/audit', `/admin/audit/${event!.id}`]) {
                    expect((await app.request(path, { method, headers })).status, `${method} ${path}`).toBe(404);
                }
            }
        });

        test('by period, the end not included', async () => {
            for (const day of ['2021-03-01', '2021-03-02', '2021-03-03']) {
                clock = new Date(`${day}T00:00:00Z`);
                await signIn();
            }
            const days = async (filters: Record<string, string>) => (await about(ana, filters)).map(e => e.at.slice(8, 10));
            expect(await days({})).toEqual(['03', '02', '01']);
            expect(await days({ from: '2021-03-02T00:00:00Z' })).toEqual(['03', '02']);
            expect(await days({ from: '2021-03-01T00:00:00Z', to: '2021-03-03T00:00:00Z' })).toEqual(['02', '01']);
            expect(await days({ from: '2021-03-01T21:00:00-03:00' })).toEqual(['03', '02']);
        });

        test('by user (part of the name or the email, whoever did it or had it done), event and result', async () => {
            await signIn('wrong');
            await signIn();
            const found = async (filters: Record<string, string>) => (await events(filters)).items.map(e => `${e.action} ${e.result}`);
            expect(await found({ user: ana.slice(0, 13).toUpperCase() })).toEqual(['sign-in success', 'sign-in failure']);
            expect(await found({ user: anaEmail, result: 'failure' })).toEqual(['sign-in failure']);
            expect(await found({ user: anaEmail, action: 'sign-out' })).toEqual([]);
            expect(await found({ user: '%' })).toEqual([]);
            expect((await events({ user: 'ana sil' })).total).toBeGreaterThanOrEqual(2);
        });

        test('in pages, the newest first', async () => {
            clock = new Date('2019-01-01T00:00:00Z');
            for (let i = 0; i < 51; i++) {
                clock = new Date(clock.getTime() + 1000);
                await signIn();
            }
            const [first, second] = [await events({ user: anaEmail }), await events({ user: anaEmail, page: '2' })];
            expect(first).toMatchObject({ total: 51, page: 1, pageSize: 50 });
            expect([first.items.length, second.items.length]).toEqual([50, 1]);
            expect(first.items[0]!.at).toBe('2019-01-01T00:00:51.000Z');
            expect(second.items[0]!.at).toBe('2019-01-01T00:00:01.000Z');
        });

        test('page 2 goes on from page 1, whatever happened in between', async () => {
            clock = new Date('2016-01-01T00:00:00Z');
            for (let i = 0; i < 52; i++) {
                clock = new Date(clock.getTime() + 1000);
                await signIn();
            }
            const first = await events({ user: anaEmail });
            for (let i = 0; i < 3; i++) {
                clock = new Date(clock.getTime() + 1000);
                await signIn();
            }
            const second = await events({ user: anaEmail, page: '2', upTo: first.upTo! });
            expect([...first.items, ...second.items].map(e => new Date(e.at).getTime() / 1000 - Date.UTC(2016, 0, 1) / 1000)).toEqual(
                Array.from({ length: 52 }, (_, i) => 52 - i),
            );
            expect(second).toMatchObject({ total: 52, upTo: first.upTo });
            expect((await events({ user: anaEmail })).total).toBe(55);
        });

        test('a page past the last one is the last one', async () => {
            await signIn('wrong');
            await signIn();
            expect(await events({ user: anaEmail, page: '9' })).toMatchObject({ page: 1, total: 2, items: [{}, {}] });
            expect(await events({ user: 'nobody at all', page: '9' })).toEqual({ items: [], total: 0, page: 1, pageSize: 50, upTo: null });
        });

        test('a filter that makes no sense is refused', async () => {
            for (const query of [
                '?from=yesterday',
                '?action=nothing',
                '?result=maybe',
                '?page=0',
                '?page=x',
                '?user=%00',
                '?from=0000-01-01T00:00:00Z',
                '?to=2026-02-30T00:00:00Z',
                `?to=${encodeURIComponent('9999-12-31T23:59:59-10:00')}`,
                '?upTo=x',
                '?upTo=99999999999999999999',
            ]) {
                expect((await read(query)).status, query).toBe(400);
            }
        });
    });

    test('are removed by the server itself once older than it keeps them', async () => {
        clock = new Date(Date.now() - 11 * DAY);
        await signIn();
        clock = new Date(Date.now() - 9 * DAY);
        await signIn();
        const stop = startAuditRetention(db, 10, undefined, 5);
        try {
            while ((await about(ana)).length > 1) {
                await Bun.sleep(5);
            }
            clock = new Date(Date.now() - 12 * DAY);
            await signIn();
            while ((await about(ana)).length > 1) {
                await Bun.sleep(5);
            }
        } finally {
            stop();
        }
        expect((await about(ana)).map(e => e.at)).toEqual([expect.any(String)]);
    });
});
