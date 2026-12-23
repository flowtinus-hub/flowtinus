import type { Database } from '#shared/database/database';
import { fail, type UseCaseResult } from '#shared/use-cases/use-case-result';

const ACTIVE_ADMIN = `SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id
                       WHERE m.workspace_id = w.id AND m.role = 'admin' AND u.status = 'active'`;

/** with the rows of the server admins locked (asServerAdmin) */
export async function refuseLastServerAdmin(tx: Database, userId: string): Promise<UseCaseResult<never> | null> {
    const others = await tx.query("SELECT 1 FROM users WHERE is_admin AND status = 'active' AND id <> $1 LIMIT 1", [userId]);
    return others.length > 0 ? null : fail('conflict', 'A server needs at least one active server admin.');
}

/** the workspace's row stays locked: its admins are taken away one at a time */
export async function refuseLastWorkspaceAdmin(tx: Database, workspaceId: string, userId: string): Promise<UseCaseResult<never> | null> {
    await tx.query('SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE', [workspaceId]);
    const others = await tx.query(`SELECT 1 FROM workspaces w WHERE w.id = $1 AND EXISTS (${ACTIVE_ADMIN} AND u.id <> $2)`, [
        workspaceId,
        userId,
    ]);
    return others.length > 0 ? null : fail('conflict', 'A workspace needs at least one active admin.');
}

export type OrphanedWorkspace = { handle: string; name: string };

/** those whose only active admin is this user */
export async function workspacesOnlyAdminOf(db: Database, userId: string): Promise<OrphanedWorkspace[]> {
    return db.query<OrphanedWorkspace>(
        `SELECT w.handle, w.name FROM workspaces w
          WHERE w.deleted_at IS NULL AND EXISTS (${ACTIVE_ADMIN} AND u.id = $1) AND NOT EXISTS (${ACTIVE_ADMIN} AND u.id <> $1)
          ORDER BY lower(w.name), w.handle`,
        [userId],
    );
}
