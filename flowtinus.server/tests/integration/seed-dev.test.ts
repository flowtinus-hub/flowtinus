import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { openDatabase, type Database } from '#shared/database/database';
import { DEV_PAT, DEV_PAT_ID, DEV_WORKSPACE_ID, SEEDED_ADMIN, seedDev, seedLocal } from '#shared/database/seed-dev';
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
            expect(users).toEqual([{ id: SEEDED_ADMIN.id, name: SEEDED_ADMIN.name, email: SEEDED_ADMIN.email, is_admin: true }]);
            expect(await db.query('SELECT workspace_id, user_id, role FROM workspace_members')).toEqual([
                { workspace_id: DEV_WORKSPACE_ID, user_id: SEEDED_ADMIN.id, role: 'admin' },
            ]);
        }));
});

describe('starting again', () => {
    const asDev =
        (db: Database) =>
        async (path: string, init: RequestInit = {}) =>
            createApp(db, 'DEV').request(path, { ...init, headers: { 'x-user-id': SEEDED_ADMIN.id, 'content-type': 'application/json' } });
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
