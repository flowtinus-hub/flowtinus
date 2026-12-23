import { API_SCOPES, insertApiToken } from '#features/api-tokens/api-tokens';
import type { Database } from './database';

/*
 * PLACEHOLDER until authentication exists
 */

export const DEV_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
export const DEV_WORKSPACE_HANDLE = 'dev';
export const SEEDED_ADMIN = { id: '00000000-0000-4000-8000-000000000002', name: 'Dev', email: 'dev@example.com' };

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
