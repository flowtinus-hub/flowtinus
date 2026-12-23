import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { cookieOf, postSignIn } from '../helpers/signed-in';
import { insertMember, insertUser, workspaceHandleOf } from '../helpers/workspaces';

setDefaultTimeout(90_000);

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

describe.skipIf(!container)('changes of users at once, on Postgres (each on its own connection)', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;

    const PASSWORD = 'correct horse battery';
    const ROUNDS = 8;

    const call = async (cookie: string, method: string, path: string, body?: unknown) => {
        const answer = await app.request(path, {
            method,
            headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: answer.status, cookie: cookieOf(answer), body: (await answer.json()) as any };
    };
    const signIn = (id: string, password = PASSWORD) => postSignIn(app, { email: `${id}@example.com`, password });
    const person = async (isAdmin = false) => {
        const id = await insertUser(db, 'Person', isAdmin);
        await setPassword(db, id, PASSWORD);
        return { id, cookie: cookieOf(await signIn(id)) };
    };
    const activeAdmins = async () => (await db.query("SELECT id FROM users WHERE is_admin AND status = 'active'")).length;

    const waiting = async () =>
        (await db.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).length;
    const until = async (what: () => Promise<boolean>) => {
        for (const end = Date.now() + 20_000; !(await what()); await Bun.sleep(20)) {
            expect(Date.now()).toBeLessThan(end);
        }
    };
    /** all of them wait for the user's row, then go on together */
    const atOnce = async <T>(id: string, requests: (() => Promise<T>)[]): Promise<T[]> => {
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const { promise: held, resolve: hold } = Promise.withResolvers<void>();
        const holding = db.transaction(async tx => {
            await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
            hold();
            await released;
        });
        await held;
        const answers = Promise.all(requests.map(request => request()));
        await until(async () => (await waiting()) === requests.length);
        release();
        await holding;
        return answers;
    };

    beforeAll(async () => {
        db = await openDatabase(container!.getConnectionUri());
        app = createApp(db, 'DEV');
    });
    afterAll(async () => {
        await db?.close();
        await container?.stop();
    });
    beforeEach(() => db.query('UPDATE users SET is_admin = false'));

    test('two uses of one invitation: one wins, with its password', async () => {
        const root = await person(true);
        const email = `${crypto.randomUUID()}@example.com`;
        const { id, link } = (await call(root.cookie, 'POST', '/admin/users', { name: 'Ana', email })).body;
        const passwords = [`${PASSWORD} one`, `${PASSWORD} two`];
        const answers = await atOnce(
            id,
            passwords.map(password => () => call('', 'POST', '/auth/invitation', { token: link.token, password })),
        );
        expect(answers.map(a => a.status).toSorted()).toEqual([200, 404]);
        const signIns = await Promise.all(passwords.map(async password => (await postSignIn(app, { email, password })).status));
        expect(signIns).toEqual(answers.map(a => (a.status === 200 ? 200 : 401)));
    });

    test('two uses of one recovery link: one wins, with its password', async () => {
        const [root, ana] = [await person(true), await person()];
        const { link } = (await call(root.cookie, 'POST', `/admin/users/${ana.id}/recovery`)).body;
        const passwords = [`${PASSWORD} one`, `${PASSWORD} two`];
        const answers = await atOnce(
            ana.id,
            passwords.map(password => () => call('', 'POST', '/auth/recovery', { token: link.token, password })),
        );
        expect(answers.map(a => a.status).toSorted()).toEqual([200, 404]);
        const signIns = await Promise.all(passwords.map(async password => (await signIn(ana.id, password)).status));
        expect(signIns).toEqual(answers.map(a => (a.status === 200 ? 200 : 401)));
    });

    test('a link used while a new one is made, or the invitation cancelled: one or the other', async () => {
        const root = await person(true);
        for (const [method, path] of [
            ['POST', 'invitation'],
            ['DELETE', 'invitation'],
        ]) {
            const email = `${crypto.randomUUID()}@example.com`;
            const { id, link } = (await call(root.cookie, 'POST', '/admin/users', { name: 'Ana', email })).body;
            const [used, changed] = await atOnce(id, [
                () => call('', 'POST', '/auth/invitation', { token: link.token, password: PASSWORD }),
                () => call(root.cookie, method!, `/admin/users/${id}/${path}`),
            ]);
            expect([used!.status, changed!.status]).toBeOneOf([
                [200, 409],
                [404, 200],
            ]);
        }
    });

    type Target = readonly [method: string, path: string, body?: unknown];
    const against = {
        demoting: (id: string): Target => ['PUT', `/admin/users/${id}/server-admin`, { isAdmin: false }],
        deactivating: (id: string): Target => ['POST', `/admin/users/${id}/deactivate`],
    };
    for (const [first, second] of [
        ['demoting', 'demoting'],
        ['deactivating', 'deactivating'],
        ['demoting', 'deactivating'],
    ] as const) {
        test(`two server admins, one ${first} and the other ${second}: one wins, and one is left`, async () => {
            const [ana, bia] = [await person(true), await person(true)];
            const lowest = [ana.id, bia.id].toSorted()[0]!;
            const answers = await atOnce(lowest, [
                () => call(ana.cookie, ...against[first](bia.id)),
                () => call(bia.cookie, ...against[second](ana.id)),
            ]);
            expect(answers.map(a => a.status).toSorted()).toEqual([200, 403]);
            expect(await activeAdmins()).toBe(1);
        });
    }

    test('a sign-in, a new token and a new password during a deactivation leave nothing that comes back', async () => {
        const root = await person(true);
        for (let i = 0; i < ROUNDS; i++) {
            const ana = await person();
            const during = [
                async () => ({ status: (await signIn(ana.id)).status }),
                () => call(ana.cookie, 'POST', '/tokens', { name: 'agent', scopes: ['flows:read'] }),
                () => call(ana.cookie, 'PUT', '/auth/password', { password: `${PASSWORD} new` }),
                () => call(ana.cookie, 'POST', '/auth/sessions/end-others'),
                () => call(root.cookie, 'POST', `/admin/users/${ana.id}/deactivate`),
            ];
            const answers = await Promise.all(during.map(request => request()));
            expect(answers.at(-1)!.status).toBe(200);
            expect(Math.max(...answers.map(a => a.status))).toBeLessThan(500);
            expect(await db.query('SELECT 1 FROM sessions WHERE user_id = $1', [ana.id])).toEqual([]);
            expect(await db.query('SELECT 1 FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL', [ana.id])).toEqual([]);
        }
    });

    test('a sign-in that proved the password before the deactivation opens no session after it', async () => {
        const [root, ana] = [await person(true), await person()];
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const { promise: held, resolve: hold } = Promise.withResolvers<void>();
        const holding = db.transaction(async tx => {
            await tx.query('SELECT 1 FROM sessions WHERE user_id = $1 FOR UPDATE', [ana.id]);
            hold();
            await released;
        });
        await held;
        const deactivation = call(root.cookie, 'POST', `/admin/users/${ana.id}/deactivate`);
        await until(async () => (await waiting()) === 1);
        const late = signIn(ana.id);
        await until(async () => (await waiting()) === 2);
        release();
        await holding;
        expect((await deactivation).status).toBe(200);
        const answer = await late;
        expect(answer.status).toBe(401);
        expect(await answer.json()).toMatchObject({ error: { message: 'Wrong email or password.' } });
    });

    test('two admins of a workspace removing each other: one is left', async () => {
        for (let i = 0; i < ROUNDS; i++) {
            const [ana, bia] = [await person(), await person()];
            const workspace = crypto.randomUUID();
            const handle = workspaceHandleOf(workspace);
            await db.query('INSERT INTO workspaces (id, handle, name) VALUES ($1, $2, $2)', [workspace, handle]);
            await insertMember(db, workspace, { id: ana.id });
            await insertMember(db, workspace, { id: bia.id });
            await Promise.all([
                call(ana.cookie, 'DELETE', `/w/${handle}/members/${bia.id}`),
                call(bia.cookie, 'DELETE', `/w/${handle}/members/${ana.id}`),
            ]);
            expect(await db.query('SELECT role FROM workspace_members WHERE workspace_id = $1', [workspace])).toEqual([{ role: 'admin' }]);
        }
    });

    test('one email in two invitations: one is made', async () => {
        const [root, other] = [await person(true), await person(true)];
        for (let i = 0; i < ROUNDS; i++) {
            const email = `${crypto.randomUUID()}@example.com`;
            const answers = await Promise.all(
                [root, other].map(({ cookie }, n) =>
                    call(cookie, 'POST', '/admin/users', { name: 'Ana', email: n ? email.toUpperCase() : email }),
                ),
            );
            expect(answers.map(a => a.status).toSorted()).toEqual([201, 409]);
        }
    });
});
