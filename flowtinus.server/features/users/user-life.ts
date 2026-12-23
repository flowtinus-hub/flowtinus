import { revokeApiTokens } from '#features/api-tokens/api-tokens';
import { recordIdentityEvent, type IdentityAction } from '#features/audit/identity-events';
import { endSessions } from '#features/authentication/session';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { refuseLastServerAdmin } from './last-admin';
import type { ManagedUser } from './server-admin';
import type { UserStatus } from './user';

type Change = { from: UserStatus; to: (user: ManagedUser) => UserStatus; action: IdentityAction };

const CHANGES = {
    accept: { from: 'invited', to: () => 'active', action: 'invitation-accepted' },
    cancel: { from: 'invited', to: () => 'deactivated', action: 'invitation-cancelled' },
    deactivate: { from: 'active', to: () => 'deactivated', action: 'user-deactivated' },
    reactivate: { from: 'deactivated', to: user => (user.everActive ? 'active' : 'invited'), action: 'user-reactivated' },
} satisfies Record<string, Change>;

export type StatusChange = keyof typeof CHANGES;

const IS: Record<UserStatus, string> = {
    invited: 'This user has not accepted the invitation yet.',
    active: 'This user is active.',
    deactivated: 'This user is deactivated.',
};

export const refuseUnless = (user: ManagedUser, ...allowed: UserStatus[]): UseCaseResult<never> | null =>
    allowed.includes(user.status) ? null : fail('conflict', IS[user.status]);

/** the user's row is locked by the caller, before anything else of theirs */
export async function changeStatus(
    tx: Database,
    user: ManagedUser,
    change: StatusChange,
    by: string,
    request: RequestContext,
    details?: Record<string, string>,
): Promise<UseCaseResult<{ status: UserStatus }>> {
    const { from, to, action }: Change = CHANGES[change];
    const status = to(user);
    const refused = refuseUnless(user, from) ?? (user.isAdmin && status !== 'active' ? await refuseLastServerAdmin(tx, user.id) : null);
    if (refused) {
        return refused;
    }

    const { client, now: at } = request;
    const about = { actor: { userId: by }, target: { type: 'user', id: user.id }, client, at } as const;
    await tx.query(
        `UPDATE users SET status = $2, is_admin = is_admin AND $2 = 'active',
                activated_at = CASE WHEN $2 = 'active' THEN coalesce(activated_at, $3) ELSE activated_at END
          WHERE id = $1`,
        [user.id, status, at],
    );
    await recordIdentityEvent(tx, { action, details, ...about });
    await tx.query('DELETE FROM user_links WHERE user_id = $1', [user.id]);
    if (status === 'deactivated') {
        if (user.isAdmin) {
            await recordIdentityEvent(tx, { action: 'server-admin-taken', ...about });
        }
        await endSessions(tx, user.id, 'all', request, by);
        await revokeApiTokens(tx, user.id, 'all', { by, client, at });
    }
    return success({ status });
}

/** true: active, and so until the transaction ends. What is made for them here, a deactivation then finds and revokes */
export async function staysActive(tx: Database, userId: string): Promise<boolean> {
    const rows = await tx.query<{ status: UserStatus }>('SELECT status FROM users WHERE id::text = $1 FOR SHARE', [userId]);
    return rows[0]?.status === 'active';
}
