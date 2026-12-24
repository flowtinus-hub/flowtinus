import { cookieOf, postSignIn, signedIn } from '../helpers/signed-in';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { openDatabase, type Database } from '#shared/database/database';
import { DEV_PAT, DEV_PAT_ID, DEV_WORKSPACE_ID, SEEDED_ADMIN, SEEDED_MEMBERS, seedDev, seedLocal } from '#shared/database/seed-dev';
import { setPassword } from '#features/authentication/password';
import { findApiToken } from '#features/api-tokens/api-tokens';
import { createApp } from '../../api/app';

setDefaultTimeout(30_000);

async function withDatabase(use: (db: Database) => Promise<void>): Promise<void> {
    const db = await openDatabase('memory://');
    try {
        await use(db);
    } finally {
        await db.close();
    }
}

describe('dev seed', () => {
    test('creates the DEV workspace, its admin user and the membership once, however many times it runs', () =>
        withDatabase(async db => {
            await seedDev(db);
            await seedDev(db);

            const rows = await db.query<{ handle: string; name: string }>('SELECT handle, name FROM workspaces WHERE id = $1', [
                DEV_WORKSPACE_ID,
            ]);
            expect(rows).toEqual([{ handle: 'dev', name: 'Dev' }]);
            const users = await db.query<{ id: string; name: string; email: string; is_admin: boolean }>(
                'SELECT id, name, email, is_admin FROM users',
            );
            expect(users.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
                { id: SEEDED_ADMIN.id, name: SEEDED_ADMIN.name, email: SEEDED_ADMIN.email, is_admin: true },
                ...SEEDED_MEMBERS.map(({ id, name, email }) => ({ id, name, email, is_admin: false })),
            ]);
            expect(await db.query('SELECT workspace_id, user_id, role FROM workspace_members ORDER BY user_id')).toEqual([
                { workspace_id: DEV_WORKSPACE_ID, user_id: SEEDED_ADMIN.id, role: 'admin' },
                ...SEEDED_MEMBERS.map(({ id, role }) => ({ workspace_id: DEV_WORKSPACE_ID, user_id: id, role })),
            ]);
        }));

    test('an admin, an editor and a viewer who can sign in, each with the password the README gives', () =>
        withDatabase(async db => {
            await seedDev(db);
            for (const { email, password, role } of [{ ...SEEDED_ADMIN, role: 'admin' }, ...SEEDED_MEMBERS]) {
                const app = createApp(db, 'DEV');
                const answer = await postSignIn(app, { email, password });
                expect(answer.status, email).toBe(200);
                const me = await app.request('/me', { headers: { cookie: cookieOf(answer) } });
                expect(await me.json()).toMatchObject({ email, workspaces: [{ handle: 'dev', role }] });
            }
        }));
});

describe('starting again', () => {
    const asDev =
        (db: Database) =>
        async (path: string, init: RequestInit = {}) =>
            createApp(db, 'DEV').request(path, {
                ...init,
                headers: { ...(await signedIn(db, SEEDED_ADMIN.id)), 'content-type': 'application/json' },
            });
    const works = async (db: Database, token: string) => (await findApiToken(db, token)) !== null;

    test('never brings back a membership or a server admin privilege that was taken', () =>
        withDatabase(async db => {
            await seedDev(db);
            await db.query('DELETE FROM workspace_members WHERE user_id = $1', [SEEDED_ADMIN.id]);
            await db.query('UPDATE users SET is_admin = false WHERE id = $1', [SEEDED_ADMIN.id]);
            await seedDev(db);

            const me = (await (await asDev(db)('/me')).json()) as { isAdmin: boolean; workspaces: unknown[] };
            expect(me).toMatchObject({ isAdmin: false, workspaces: [] });
        }));

    test('never puts back a changed password, a removed editor or an edited profile', () =>
        withDatabase(async db => {
            await seedDev(db);
            const [editor] = SEEDED_MEMBERS;
            await setPassword(db, SEEDED_ADMIN.id, 'a password of my own');
            await db.query('DELETE FROM workspace_members WHERE user_id = $1', [editor.id]);
            await db.query("UPDATE users SET name = 'Someone' WHERE id = $1", [editor.id]);
            await seedDev(db);

            const app = createApp(db, 'DEV');
            expect((await postSignIn(app, SEEDED_ADMIN)).status).toBe(401);
            expect((await postSignIn(app, { ...SEEDED_ADMIN, password: 'a password of my own' })).status).toBe(200);
            expect(await db.query('SELECT 1 FROM workspace_members WHERE user_id = $1', [editor.id])).toEqual([]);
            expect(await db.query('SELECT name FROM users WHERE id = $1', [editor.id])).toEqual([{ name: 'Someone' }]);
        }));

    test('gives a seeded user the password a stopped start did not get to', () =>
        withDatabase(async db => {
            await seedDev(db);
            await db.query('DELETE FROM user_passwords');
            await seedDev(db);
            expect((await postSignIn(createApp(db, 'DEV'), SEEDED_MEMBERS[0])).status).toBe(200);
        }));

    test('keeps a revoked token revoked, until SEED_DEV_PAT changes', () =>
        withDatabase(async db => {
            await seedDev(db, 'ftn_first');
            expect(await works(db, 'ftn_first')).toBe(true);
            expect((await asDev(db)(`/tokens/${DEV_PAT_ID}/revoke`, { method: 'POST' })).status).toBe(200);
            await seedDev(db, 'ftn_first');
            expect(await works(db, 'ftn_first')).toBe(false);

            await seedDev(db, 'ftn_second');
            expect(await works(db, 'ftn_second')).toBe(true);
            expect(await works(db, 'ftn_first')).toBe(false);
            await seedDev(db, 'ftn_second');
            expect(await works(db, 'ftn_second')).toBe(true);
        }));
});

describe('local seed', () => {
    test('one admin user and a token for the MCP, never a workspace, however many times it runs', () =>
        withDatabase(async db => {
            await seedLocal(db);
            await seedLocal(db);

            expect(await db.query('SELECT id FROM workspaces')).toEqual([]);
            expect(await db.query('SELECT id, is_admin FROM users')).toEqual([{ id: SEEDED_ADMIN.id, is_admin: true }]);
            expect(await db.query('SELECT user_id FROM user_passwords')).toEqual([]);
            const app = createApp(db, 'LOCAL');
            const listed = await app.request('/mcp', {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${DEV_PAT}`,
                    'content-type': 'application/json',
                    accept: 'application/json, text/event-stream',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            });
            expect(listed.status).toBe(200);
        }));
});
