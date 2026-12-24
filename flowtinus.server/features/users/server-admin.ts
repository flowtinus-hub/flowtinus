import type { Database } from '#shared/database/database';
import { transactionAgainIfBeaten } from '#shared/database/unique-violation';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { fail, type UseCaseResult } from '#shared/use-cases/use-case-result';
import type { UserStatus } from './user';

export async function requireServerAdmin(db: Database, userId: string, what: string): Promise<UseCaseResult<never> | null> {
    // compared as text: a userId that is no uuid is nobody's, not an error
    const rows = await db.query("SELECT 1 FROM users WHERE id::text = $1 AND is_admin AND status = 'active'", [userId]);
    return rows.length > 0 ? null : fail('forbidden', `Only a server admin can ${what}.`);
}

export type AdminRequest = RequestContext & { db: Database; userId: string };

export type ManagedUser = { id: string; email: string; status: UserStatus; isAdmin: boolean; everActive: boolean };

export const MANAGED_USER = 'u.id, u.email, u.status, u.is_admin AS "isAdmin", u.activated_at IS NOT NULL AS "everActive"';

/**
 * A change only a server admin makes. The rows of every server admin and of the user changed stay locked, in the order
 * of their ids, before anything else is: two changes at once go one after the other, and the second finds out when the
 * first took its privilege. NO KEY: an audit event of these users, written by another transaction, does not wait.
 */
export async function asServerAdmin<T>(
    { db, userId }: AdminRequest,
    what: string,
    work: (tx: Database, locked: ManagedUser[]) => Promise<UseCaseResult<T>>,
    targetId?: string,
): Promise<UseCaseResult<T>> {
    return transactionAgainIfBeaten(db, async tx => {
        const locked = await tx.query<ManagedUser>(
            `SELECT ${MANAGED_USER} FROM users u WHERE u.is_admin OR u.id = $1 OR u.id = $2 ORDER BY u.id FOR NO KEY UPDATE`,
            [userId, targetId ?? null],
        );
        return (await requireServerAdmin(tx, userId, what)) ?? work(tx, locked);
    });
}

export async function onUser<T>(
    admin: AdminRequest,
    targetId: string,
    what: string,
    work: (tx: Database, user: ManagedUser) => Promise<UseCaseResult<T>>,
): Promise<UseCaseResult<T>> {
    return asServerAdmin(
        admin,
        what,
        async (tx, locked) => {
            const user = locked.find(({ id }) => id === targetId);
            return user ? work(tx, user) : fail('not-found', 'User not found.');
        },
        targetId,
    );
}
