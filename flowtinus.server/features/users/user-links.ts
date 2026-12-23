import { recordIdentityEvent } from '#features/audit/identity-events';
import type { InvitedUser } from '#features/authentication/external-identities';
import type { NewSignInMethod } from '#features/authentication/identity';
import { hashOfSecret, newSecretValue } from '#features/authentication/secret-value';
import { endSessions } from '#features/authentication/session';
import { signIn } from '#features/authentication/sign-in';
import { forgiveAttempts } from '#features/authentication/sign-in-attempts';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import type { ManagedUser } from './server-admin';
import { changeStatus } from './user-life';

export type LinkKind = 'invitation' | 'recovery';

const HOURS: Record<LinkKind, number> = { invitation: 7 * 24, recovery: 1 };

const WHAT: Record<LinkKind, string> = { invitation: 'invitation', recovery: 'recovery link' };

export const linkHashOf = hashOfSecret;

/** `token`: shown once to who made it, and kept nowhere */
export type NewLink = { token: string; expiresAt: string };

/** voids the one before it, and keeps what an invitation says of the email at the provider */
export async function makeLink(tx: Database, userId: string, kind: LinkKind, now: Date): Promise<NewLink> {
    const token = newSecretValue();
    const expiresAt = new Date(now.getTime() + HOURS[kind] * 60 * 60 * 1000);
    await tx.query(
        `INSERT INTO user_links (user_id, kind, token_hash, expires_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, kind) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`,
        [userId, kind, linkHashOf(token), expiresAt],
    );
    return { token, expiresAt: expiresAt.toISOString() };
}

type LinkedUser = ManagedUser & InvitedUser & { name: string };

async function userOfLink(db: Database, kind: LinkKind, linkHash: string, now: Date): Promise<LinkedUser | null> {
    const [user] = await db.query<LinkedUser>(
        `SELECT u.id, u.name, u.email, u.status, u.is_admin AS "isAdmin", u.activated_at IS NOT NULL AS "everActive",
                l.provider_method AS "providerMethod", l.provider_email AS "providerEmail"
           FROM user_links l JOIN users u ON u.id = l.user_id
          WHERE l.kind = $1 AND l.token_hash = $2 AND l.expires_at > $3 AND u.status = $4`,
        [kind, linkHash, now, kind === 'invitation' ? 'invited' : 'active'],
    );
    return user ?? null;
}

const notGood = (kind: LinkKind) =>
    fail('not-found', `This ${WHAT[kind]} is not valid: it was used, replaced or it expired. Ask a server admin for a new one.`);

/** whose link it is, for its page; it is not used up */
export async function readLink(
    db: Database,
    kind: LinkKind,
    token: string,
    now: Date,
): Promise<UseCaseResult<{ name: string; email: string }>> {
    const user = await userOfLink(db, kind, linkHashOf(token), now);
    return user ? success({ name: user.name, email: user.email }) : notGood(kind);
}

/** the user's row is locked before the link is read for good: of two uses at once, the second finds it gone */
async function withLink<T>(
    db: Database,
    { kind, linkHash, by }: { kind: LinkKind; linkHash: string; by: NewSignInMethod<LinkedUser> },
    { now }: RequestContext,
    work: (tx: Database, user: LinkedUser) => Promise<UseCaseResult<T>>,
): Promise<UseCaseResult<T>> {
    return db.transaction(async tx => {
        const found = await userOfLink(tx, kind, linkHash, now);
        if (!found) {
            return notGood(kind);
        }
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [found.id]);
        const user = await userOfLink(tx, kind, linkHash, now);
        if (!user) {
            return notGood(kind);
        }
        const given = await by.give(tx, user);
        return given.ok ? work(tx, user) : given;
    });
}

/** the invited user, now active, and the value of the session it opens */
export const acceptInvitation = (
    db: Database,
    linkHash: string,
    by: NewSignInMethod<InvitedUser>,
    before: string | undefined,
    request: RequestContext,
) =>
    withLink(db, { kind: 'invitation', linkHash, by }, request, async (tx, user) => {
        const changed = await changeStatus(tx, user, 'accept', user.id, request);
        if (!changed.ok) {
            return changed;
        }
        const session = { userId: user.id, method: by.method, authenticatedAt: by.authenticatedAt };
        return success({ userId: user.id, value: await signIn(tx, session, before, request) });
    });

/** with the user's row locked, once they have their new way to sign in */
export async function accessRecovered(
    tx: Database,
    { id, email }: ManagedUser,
    request: RequestContext,
    details?: Record<string, string>,
): Promise<void> {
    const { client, now: at } = request;
    await tx.query("DELETE FROM user_links WHERE user_id = $1 AND kind = 'recovery'", [id]);
    await recordIdentityEvent(tx, { action: 'recovery-used', actor: { userId: id }, target: { type: 'user', id }, details, client, at });
    await endSessions(tx, id, 'all', request);
    // the wait their own wrong passwords started would keep them out with the new one
    await forgiveAttempts(tx, { email, address: null });
}

export const recoverAccess = (db: Database, linkHash: string, by: NewSignInMethod, request: RequestContext) =>
    withLink(db, { kind: 'recovery', linkHash, by }, request, async (tx, user) => {
        await accessRecovered(tx, user, request);
        return success({ userId: user.id });
    });
