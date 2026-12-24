import { API_SCOPES, insertApiToken } from '#features/api-tokens/api-tokens';
import { setPassword } from '#features/authentication/password';
import type { Database } from './database';

export const DEV_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
export const DEV_WORKSPACE_HANDLE = 'dev';
export const SEEDED_ADMIN = {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Dev',
    email: 'dev@example.com',
    password: 'flowtinus-dev-admin',
};

/** passwords as public as DEV_PAT, and for the same servers only */
export const SEEDED_MEMBERS = [
    {
        id: '00000000-0000-4000-8000-000000000004',
        name: 'Dev editor',
        email: 'editor@example.com',
        role: 'editor',
        password: 'flowtinus-dev-editor',
    },
    {
        id: '00000000-0000-4000-8000-000000000005',
        name: 'Dev viewer',
        email: 'viewer@example.com',
        role: 'viewer',
        password: 'flowtinus-dev-viewer',
    },
] as const;

/**
 * The dev user's personal access token, for an agent on this machine (the MCP at /mcp): every v1 scope, no expiry. Fine in
 * git: the seed only runs with SEED_DEV=true and on a local server, never with real data. SEED_DEV_PAT (flowtinus.server/.env) replaces the value.
 */
export const DEV_PAT = 'ftn_dev_local_only_change_with_SEED_DEV_PAT';
export const DEV_PAT_ID = '00000000-0000-4000-8000-000000000003';

export async function seedDev(db: Database, pat = process.env.SEED_DEV_PAT || DEV_PAT): Promise<void> {
    await seedLocal(db, pat);
    // the membership only with the workspace it comes with: one removed since is not put back
    await db.query(
        `WITH made AS (
           INSERT INTO workspaces (id, handle, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING RETURNING id
         )
         INSERT INTO workspace_members (workspace_id, user_id, role) SELECT id, $4, 'admin' FROM made`,
        [DEV_WORKSPACE_ID, DEV_WORKSPACE_HANDLE, 'Dev', SEEDED_ADMIN.id],
    );
    await seedPassword(db, SEEDED_ADMIN);
    for (const member of SEEDED_MEMBERS) {
        await db.query(
            `WITH made AS (
               INSERT INTO users (id, name, email) SELECT $1, $2, $3::text
                WHERE NOT EXISTS (SELECT 1 FROM user_emails WHERE lower(email) = lower($3::text)) ON CONFLICT DO NOTHING RETURNING id
             )
             INSERT INTO workspace_members (workspace_id, user_id, role) SELECT $4, id, $5 FROM made`,
            [member.id, member.name, member.email, DEV_WORKSPACE_ID, member.role],
        );
        await seedPassword(db, member);
    }
}

async function seedPassword(db: Database, { id, password }: { id: string; password: string }): Promise<void> {
    const [without] = await db.query(
        'SELECT id FROM users WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM user_passwords WHERE user_id = $1)',
        [id],
    );
    if (without) {
        await setPassword(db, id, password);
    }
}

/** a local server's seed: the dev admin and its token, never a workspace (those come from the clone's folders) */
export async function seedLocal(db: Database, pat = process.env.SEED_DEV_PAT || DEV_PAT): Promise<void> {
    await db.query(
        `INSERT INTO users (id, name, email, is_admin)
                    VALUES ($1, $2, $3, true) ON CONFLICT (id) DO NOTHING`,
        [SEEDED_ADMIN.id, SEEDED_ADMIN.name, SEEDED_ADMIN.email],
    );
    await insertApiToken(db, {
        id: DEV_PAT_ID,
        userId: SEEDED_ADMIN.id,
        name: 'Dev (seed)',
        token: pat,
        scopes: API_SCOPES,
    });
}
