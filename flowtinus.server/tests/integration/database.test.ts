import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { PasswordAdapter } from '#features/authentication/password';
import { isSetupOpen } from '#features/authentication/setup';
import { DEV_WORKSPACE_ID, SEEDED_ADMIN, seedDev } from '#shared/database/seed-dev';
import { ANA, insertMember, insertWorkspace } from '../helpers/workspaces';
import { openDatabase } from '../../shared/database/database';
import { migrate, readMigrations } from '../../shared/database/migrate';

// PGlite starts a whole Postgres in WebAssembly: the first test can take several seconds
setDefaultTimeout(30_000);

describe('database', () => {
    test('applies every migration to an empty database', async () => {
        const db = await openDatabase('memory://');
        try {
            const applied = await db.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
            // by name, 10_ sorts before 1_: the same set
            expect(applied.map(r => r.name).sort()).toEqual((await readMigrations()).map(m => m.name).sort());
            const tables = await db.query<{ table_name: string }>(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
            );
            expect(tables.map(t => t.table_name).sort()).toEqual(
                [
                    'api_tokens',
                    'audit_events',
                    'connections',
                    'deployment_history',
                    'deployed_scripts',
                    'deployments',
                    'emergency_recovery',
                    'emergency_rollbacks',
                    'external_identities',
                    'flow_schedules',
                    'flow_versions',
                    'flow_webhooks',
                    'flows',
                    'folders',
                    'git_commits',
                    'git_reconciles',
                    'pending_merges',
                    'pins',
                    'workspace_members',
                    'workspace_settings',
                    'workspaces',
                    'projects',
                    'promotions',
                    'runs',
                    'schema_migrations',
                    'script_blobs',
                    'script_folders',
                    'sessions',
                    'sign_in_attempts',
                    'user_passwords',
                    'user_photos',
                    'working_copy',
                    'secrets',
                    'server_setup',
                    'started_sign_ins',
                    'supervisors',
                    'test_runs',
                    'user_branches',
                    'user_emails',
                    'user_links',
                    'users',
                    'variables',
                ].sort(),
            );
        } finally {
            await db.close();
        }
    });

    test('running again applies nothing', async () => {
        const db = await openDatabase('memory://');
        try {
            expect(await migrate(db)).toEqual([]);
        } finally {
            await db.close();
        }
    });

    test('a database from before the sessions keeps its users, workspaces, memberships and work, and its admin signs in', async () => {
        const db = await openDatabase('memory://');
        try {
            await db.exec('DROP TABLE sessions, user_passwords, sign_in_attempts');
            await db.query("DELETE FROM schema_migrations WHERE name IN ('23_sessions.sql', '25_session_user_agent.sql')");
            await db.query("INSERT INTO workspaces (id, handle, name) VALUES ($1, 'renamed', 'Renamed')", [DEV_WORKSPACE_ID]);
            await insertMember(db, DEV_WORKSPACE_ID, { id: SEEDED_ADMIN.id, name: 'Renamed too', isAdmin: true });
            await db.query('UPDATE users SET email = $1 WHERE id = $2', [SEEDED_ADMIN.email, SEEDED_ADMIN.id]);
            await insertMember(db, DEV_WORKSPACE_ID, { id: ANA, role: 'viewer' });
            const projectId = crypto.randomUUID();
            await db.query("INSERT INTO projects (id, workspace_id, name, description) VALUES ($1, $2, 'Sales', '')", [
                projectId,
                DEV_WORKSPACE_ID,
            ]);
            const kept = async () => ({
                users: await db.query('SELECT * FROM users WHERE id = ANY($1) ORDER BY id', [[SEEDED_ADMIN.id, ANA]]),
                members: await db.query('SELECT * FROM workspace_members WHERE user_id = ANY($1) ORDER BY user_id', [
                    [SEEDED_ADMIN.id, ANA],
                ]),
                workspaces: await db.query('SELECT * FROM workspaces'),
                projects: await db.query('SELECT * FROM projects'),
            });
            const before = await kept();

            expect(await migrate(db)).toEqual(['23_sessions.sql', '25_session_user_agent.sql']);
            await seedDev(db);
            expect(await kept()).toEqual(before);

            const proof = await new PasswordAdapter(db, () => new Date()).prove({
                email: SEEDED_ADMIN.email,
                password: SEEDED_ADMIN.password,
            });
            expect(proof?.who).toEqual({ userId: SEEDED_ADMIN.id });
        } finally {
            await db.close();
        }
    });

    test('a database from before the setup that has a server admin is already set up, its users kept', async () => {
        const db = await openDatabase('memory://');
        try {
            await db.exec('DROP TABLE audit_events, server_setup; DROP FUNCTION server_setup_done CASCADE');
            await db.query("DELETE FROM schema_migrations WHERE name = '24_audit_and_setup.sql'");
            await seedDev(db);
            const users = await db.query('SELECT * FROM users ORDER BY id');

            expect(await migrate(db)).toEqual(['24_audit_and_setup.sql']);
            expect(await db.query('SELECT * FROM users ORDER BY id')).toEqual(users);
            expect(await isSetupOpen(db)).toBe(false);
        } finally {
            await db.close();
        }
    });

    test('a database from before the life of its users keeps them, all active, with their emails and handles', async () => {
        const db = await openDatabase('memory://');
        try {
            await db.query(
                "INSERT INTO users (id, name, email, is_admin, created_at) VALUES ($1, 'Ana', 'Ana@example.com', true, '2020-01-01Z')",
                [ANA],
            );
            await db.exec(`DROP TABLE user_emails, user_links; DROP FUNCTION users_email_kept CASCADE;
                           ALTER TABLE users DROP COLUMN status, DROP COLUMN activated_at`);
            await db.query("DELETE FROM schema_migrations WHERE name = '26_user_life.sql'");
            const [before] = await db.query('SELECT * FROM users');

            expect(await migrate(db)).toEqual(['26_user_life.sql']);
            expect(await db.query('SELECT * FROM users')).toEqual([
                { ...before, status: 'active', activated_at: new Date('2020-01-01T00:00:00Z') },
            ]);
            expect(await db.query('SELECT user_id, email FROM user_emails')).toEqual([{ user_id: ANA, email: 'Ana@example.com' }]);
        } finally {
            await db.close();
        }
    });

    test('an edited migration is an error', async () => {
        const db = await openDatabase('memory://');
        try {
            const [first, ...rest] = await readMigrations();
            const edited = { ...first!, sql: `${first!.sql}\n-- edited`, checksum: 'different' };
            await expect(migrate(db, [edited, ...rest])).rejects.toThrow(/was edited after it was applied/);
        } finally {
            await db.close();
        }
    });

    test('an execution run needs a version', async () => {
        const db = await openDatabase('memory://');
        try {
            const workspace = crypto.randomUUID();
            await insertWorkspace(db, workspace, 'Acme');
            await expect(
                db.query(
                    "INSERT INTO runs (id, workspace_id, flow_id, mode, status, trigger) VALUES ($1, $2, $3, 'execution', 'queued', 'manual')",
                    [crypto.randomUUID(), workspace, crypto.randomUUID()],
                ),
            ).rejects.toThrow();
        } finally {
            await db.close();
        }
    });
});

describe('without Postgres', () => {
    test('no DATABASE_URL, or a Postgres that does not answer: one clear message on what to do', async () => {
        const { DatabaseUnavailableError } = await import('#shared/database/database');
        await expect(openDatabase(undefined)).rejects.toBeInstanceOf(DatabaseUnavailableError);
        await expect(openDatabase(undefined)).rejects.toThrow('docker compose up -d');
        const unreachable = openDatabase('postgres://flowtinus:flowtinus@127.0.0.1:1/flowtinus');
        await expect(unreachable).rejects.toBeInstanceOf(DatabaseUnavailableError);
        await expect(openDatabase('postgres://flowtinus:flowtinus@127.0.0.1:1/flowtinus')).rejects.toThrow(
            'Postgres at postgres://127.0.0.1:1/flowtinus does not answer.',
        );
    });
});
