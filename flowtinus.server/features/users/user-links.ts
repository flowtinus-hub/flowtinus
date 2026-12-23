import { recordIdentityEvent } from '#features/audit/identity-events';
import { PASSWORD_METHOD, setPassword } from '#features/authentication/password';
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

const hashOf = (token: string) => new Bun.CryptoHasher('sha256').update(token).digest('hex');

/** `token`: shown once to who made it, and kept nowhere */
export type NewLink = { token: string; expiresAt: string };

/** voids the one before it */
export async function makeLink(tx: Database, userId: string, kind: LinkKind, now: Date): Promise<NewLink> {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const expiresAt = new Date(now.getTime() + HOURS[kind] * 60 * 60 * 1000);
    await tx.query(
        `INSERT INTO user_links (user_id, kind, token_hash, expires_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, kind) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`,
        [userId, kind, hashOf(token), expiresAt],
    );
    return { token, expiresAt: expiresAt.toISOString() };
}

type LinkedUser = ManagedUser & { name: string };

async function userOfLink(db: Database, kind: LinkKind, token: string, now: Date): Promise<LinkedUser | null> {
    const [user] = await db.query<LinkedUser>(
        `SELECT u.id, u.name, u.email, u.status, u.is_admin AS "isAdmin", u.activated_at IS NOT NULL AS "everActive"
           FROM user_links l JOIN users u ON u.id = l.user_id
          WHERE l.kind = $1 AND l.token_hash = $2 AND l.expires_at > $3 AND u.status = $4`,
        [kind, hashOf(token), now, kind === 'invitation' ? 'invited' : 'active'],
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
    const user = await userOfLink(db, kind, token, now);
    return user ? success({ name: user.name, email: user.email }) : notGood(kind);
}

/** the user's row is locked before the link is read for good: of two uses at once, the second finds it gone */
async function withLink<T>(
    db: Database,
    { kind, token, password }: { kind: LinkKind; token: string; password: string },
    { now }: RequestContext,
    work: (tx: Database, user: LinkedUser) => Promise<UseCaseResult<T>>,
): Promise<UseCaseResult<T>> {
    return db.transaction(async tx => {
        const found = await userOfLink(tx, kind, token, now);
        if (!found) {
            return notGood(kind);
        }
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [found.id]);
        const user = await userOfLink(tx, kind, token, now);
        if (!user) {
            return notGood(kind);
        }
        const withPassword = await setPassword(tx, user.id, password);
        return withPassword.ok ? work(tx, user) : withPassword;
    });
}

type LinkUse = { token: string; password: string };

/** the invited user, now active, and the value of the session it opens */
export const acceptInvitation = (db: Database, use: LinkUse, before: string | undefined, request: RequestContext) =>
    withLink(db, { kind: 'invitation', ...use }, request, async (tx, user) => {
        const changed = await changeStatus(tx, user, 'accept', user.id, request);
        if (!changed.ok) {
            return changed;
        }
        const session = { userId: user.id, method: PASSWORD_METHOD, authenticatedAt: request.now };
        return success({ userId: user.id, value: await signIn(tx, session, before, request) });
    });

export const recoverAccess = (db: Database, use: LinkUse, request: RequestContext) =>
    withLink(db, { kind: 'recovery', ...use }, request, async (tx, user) => {
        const { client, now: at } = request;
        await tx.query("DELETE FROM user_links WHERE user_id = $1 AND kind = 'recovery'", [user.id]);
        const actor = { userId: user.id };
        await recordIdentityEvent(tx, { action: 'recovery-used', actor, target: { type: 'user', id: user.id }, client, at });
        await endSessions(tx, user.id, 'all', request);
        // the wait their own wrong passwords started would keep them out with the new one
        await forgiveAttempts(tx, { email: user.email, address: null });
        return success({ userId: user.id });
    });
