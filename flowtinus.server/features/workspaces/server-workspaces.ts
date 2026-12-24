import { recordIdentityEvent } from '#features/audit/identity-events';
import { asServerAdmin, requireServerAdmin, type AdminRequest } from '#features/users/server-admin';
import type { UserStatus } from '#features/users/user';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import type { WorkspaceRole } from './workspace-member';

export type ServerWorkspace = {
    id: string;
    handle: string;
    name: string;
    archived: boolean;
    members: { userId: string; name: string; email: string; role: WorkspaceRole; status: UserStatus }[];
};

/** every workspace of the server, with its name and members and nothing of its content */
export async function listServerWorkspaces({ db, userId }: AdminRequest): Promise<UseCaseResult<{ items: ServerWorkspace[] }>> {
    const denied = await requireServerAdmin(db, userId, 'see every workspace');
    if (denied) {
        return denied;
    }
    const items = await db.query<ServerWorkspace>(
        `SELECT w.id, w.handle, w.name, w.deleted_at IS NOT NULL AS archived,
                (SELECT coalesce(json_agg(json_build_object('userId', u.id, 'name', u.name, 'email', u.email, 'role', m.role, 'status', u.status)
                                          ORDER BY lower(u.name), u.id), '[]')
                   FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id) AS members
           FROM workspaces w ORDER BY lower(w.name), w.handle`,
    );
    return success({ items });
}

export const enterWorkspace = (admin: AdminRequest, workspaceId: string): Promise<UseCaseResult<{ handle: string }>> =>
    asServerAdmin<{ handle: string }>(admin, 'enter a workspace', async tx => {
        const { userId, client, now: at } = admin;
        const [workspace] = await tx.query<{ handle: string }>('SELECT handle FROM workspaces WHERE id = $1 FOR NO KEY UPDATE', [
            workspaceId,
        ]);
        if (!workspace) {
            return fail('not-found', 'Workspace not found.');
        }
        const place = [workspaceId, userId];
        const [member] = await tx.query<{ role: WorkspaceRole }>(
            'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
            place,
        );
        if (member?.role === 'admin') {
            return fail('conflict', 'You are already an admin of this workspace.');
        }
        await tx.query(
            `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'admin')
             ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'admin'`,
            place,
        );
        await recordIdentityEvent(tx, {
            action: 'workspace-entered',
            actor: { userId },
            target: { type: 'user', id: userId },
            workspaceId,
            details: { ...(member && { from: member.role }), to: 'admin' },
            client,
            at,
        });
        return success(workspace);
    });
