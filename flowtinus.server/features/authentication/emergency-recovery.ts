import { recordIdentityEvent } from '#features/audit/identity-events';
import type { ManagedUser } from '#features/users/server-admin';
import type { UserStatus } from '#features/users/user';
import { changeStatus } from '#features/users/user-life';
import { accessRecovered } from '#features/users/user-links';
import type { SignInMethods } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { UseCaseFailure } from '#shared/use-cases/use-case-failure';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { emergencySessionStands, openEmergencySession, type EmergencySession } from './emergency-session';
import type { NewSignInMethod } from './identity';
import { usableMethods } from './own-methods';
import { hashOfSecret, newSecretValue } from './secret-value';
import { endSession, recordSessionEnded } from './session';
import { isSetupOpen } from './setup';

export const EMERGENCY_LINK_MINUTES = 15;

export const BY_EMERGENCY = { by: 'emergency' };

export type NoEmergencyLink = 'not-set-up' | 'unknown-email' | 'never-active';

/** voids the link before it and ends the session that one opened */
export async function makeEmergencyLink(db: Database, email: string, now: Date): Promise<{ token: string } | { refused: NoEmergencyLink }> {
    return db.transaction(async tx => {
        if (await isSetupOpen(tx)) {
            return { refused: 'not-set-up' };
        }
        const [user] = await tx.query<{ id: string; everActive: boolean }>(
            'SELECT id, activated_at IS NOT NULL AS "everActive" FROM users WHERE lower(email) = lower($1) FOR SHARE',
            [email],
        );
        if (!user?.everActive) {
            return { refused: user ? 'never-active' : 'unknown-email' };
        }

        const token = newSecretValue();
        await tx.query(
            `INSERT INTO emergency_recovery (user_id, link_hash, expires_at) VALUES ($1, $2, $3::timestamptz + $4::int * interval '1 minute')
             ON CONFLICT (only_row) DO UPDATE SET user_id = EXCLUDED.user_id, link_hash = EXCLUDED.link_hash,
               session_id = NULL, session_hash = NULL, expires_at = EXCLUDED.expires_at`,
            [user.id, hashOfSecret(token), now, EMERGENCY_LINK_MINUTES],
        );
        const target = { type: 'user', id: user.id } as const;
        await recordIdentityEvent(tx, { action: 'emergency-recovery-created', actor: 'command', target, at: now });
        return { token };
    });
}

export type EmergencyUser = { name: string; email: string; status: UserStatus; isAdmin: boolean };

const USER = 'u.name, u.email, u.status, u.is_admin AS "isAdmin"';

const notGood = () =>
    fail('not-found', 'This emergency link is not valid: it was used, replaced or it expired. Make a new one on the server.');

/** whose link it is, for its page; it is not used up */
export async function readEmergencyLink(db: Database, token: string, now: Date): Promise<UseCaseResult<EmergencyUser>> {
    const [user] = await db.query<EmergencyUser>(
        `SELECT ${USER} FROM emergency_recovery e JOIN users u ON u.id = e.user_id WHERE e.link_hash = $1 AND e.expires_at > $2`,
        [hashOfSecret(token), now],
    );
    return user ? success(user) : notGood();
}

/** the value of the session it opens, in place of the one the browser had */
export async function takeEmergencyLink(
    db: Database,
    token: string,
    before: string | undefined,
    request: RequestContext,
): Promise<UseCaseResult<string>> {
    const linkHash = hashOfSecret(token);
    return db.transaction(async tx => {
        const [link] = await tx.query<{ userId: string }>('SELECT user_id AS "userId" FROM emergency_recovery WHERE link_hash = $1', [
            linkHash,
        ]);
        if (!link) {
            return notGood();
        }
        const { userId } = link;
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
        const value = await openEmergencySession(tx, linkHash, request.now);
        if (value === null) {
            return notGood();
        }

        const { client, now: at } = request;
        const target = { type: 'user', id: userId } as const;
        await recordIdentityEvent(tx, { action: 'emergency-recovery-used', actor: { userId }, target, client, at });
        const ended = before ? await endSession(tx, before) : null;
        if (ended) {
            await recordSessionEnded(tx, { of: ended.userId, by: userId }, request);
        }
        return success(value);
    });
}

export async function emergencyUser(db: Database, { userId }: EmergencySession): Promise<EmergencyUser> {
    const [user] = await db.query<EmergencyUser>(`SELECT ${USER} FROM users u WHERE u.id = $1`, [userId]);
    return user!;
}

/** null: the session is over. The user's row is locked before the session is looked at for good */
async function inEmergency<T>(
    db: Database,
    { userId, sessionId }: Pick<EmergencySession, 'userId' | 'sessionId'>,
    now: Date,
    work: (tx: Database, user: ManagedUser) => Promise<UseCaseResult<T>>,
): Promise<UseCaseResult<T> | null> {
    return db.transaction(async tx => {
        const [user] = await tx.query<ManagedUser>(
            `SELECT id, email, status, is_admin AS "isAdmin", activated_at IS NOT NULL AS "everActive"
               FROM users WHERE id = $1 FOR NO KEY UPDATE`,
            [userId],
        );
        return (await emergencySessionStands(tx, sessionId, now)) ? work(tx, user!) : null;
    });
}

export const recoverInEmergency = (
    db: Database,
    session: Pick<EmergencySession, 'userId' | 'sessionId'>,
    by: NewSignInMethod,
    request: RequestContext,
) =>
    inEmergency(db, session, request.now, async (tx, user) => {
        const given = await by.give(tx, user);
        if (!given.ok) {
            return given;
        }
        if (user.status !== 'active') {
            const changed = await changeStatus(tx, user, 'reactivate', user.id, request, BY_EMERGENCY);
            if (!changed.ok) {
                throw new UseCaseFailure(changed.error.code, changed.error.message);
            }
        }
        await accessRecovered(tx, user, request, BY_EMERGENCY);
        return success({ userId: user.id });
    });

export const becomeServerAdminInEmergency = (db: Database, session: EmergencySession, { client, now: at }: RequestContext) =>
    inEmergency<{ isAdmin: true }>(db, session, at, async (tx, { id, status, isAdmin }) => {
        if (status !== 'active') {
            return fail('conflict', 'This user is deactivated: recover their access first.');
        }
        if (!isAdmin) {
            await tx.query('UPDATE users SET is_admin = true WHERE id = $1', [id]);
            const [actor, target] = [{ userId: id }, { type: 'user', id } as const];
            await recordIdentityEvent(tx, { action: 'server-admin-given', actor, target, details: BY_EMERGENCY, client, at });
        }
        return success({ isAdmin: true });
    });

/** by what the server has of them: whether they still know the password, or the provider answers, it cannot tell */
export async function canServerAdminSignIn(db: Database, methods: SignInMethods): Promise<boolean> {
    for (const { id } of await db.query<{ id: string }>("SELECT id FROM users WHERE is_admin AND status = 'active'")) {
        const { password, identities } = await usableMethods(db, id, methods);
        if (password || identities.length > 0) {
            return true;
        }
    }
    return false;
}

/** not so for a server never set up, which has the setup code */
export const needsEmergencyRecovery = async (db: Database, methods: SignInMethods): Promise<boolean> =>
    !(await isSetupOpen(db)) && !(await canServerAdminSignIn(db, methods));
