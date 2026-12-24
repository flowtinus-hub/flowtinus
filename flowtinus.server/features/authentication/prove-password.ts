import { staysActive } from '#features/users/user-life';
import { PASSWORD_METHOD } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { PasswordAdapter, type PasswordProof } from './password';
import { markAuthenticated, type SessionIdentity } from './session';
import { recordFailedSignIn, recordWaits, signIn } from './sign-in';
import { forgiveAttempts, takeAttempt, type Counted } from './sign-in-attempts';

type Credentials = { email: string; password: string };
type TooSoon = { allowed: false; waitSeconds: number };

/** `waits`: those a wrong password starts, for the caller to record */
async function provePassword(
    db: Database,
    credentials: Credentials,
    request: RequestContext,
): Promise<TooSoon | { allowed: true; proof: PasswordProof | null; waits: Counted[] }> {
    const from = { email: credentials.email, address: request.client.address };
    const attempt = await takeAttempt(db, from, request.now);
    if (!attempt.allowed) {
        await recordWaits(db, from.email, attempt.starts, request);
        return attempt;
    }

    const proof = await new PasswordAdapter(db, () => request.now).prove(credentials);
    if (!proof) {
        return { allowed: true, proof, waits: attempt.starts };
    }
    await forgiveAttempts(db, from);
    return { allowed: true, proof, waits: [] };
}

/** null: the password proved was changed, or the user deactivated, meanwhile */
async function whilePasswordStands<T>(db: Database, { who, hash }: PasswordProof, work: (tx: Database) => Promise<T>): Promise<T | null> {
    return db.transaction(async tx => {
        if (!(await staysActive(tx, who.userId))) {
            return null;
        }
        // a statement of its own: one that waited for the lock would still see the hash from before the wait
        const same = await tx.query('SELECT 1 FROM user_passwords WHERE user_id = $1 AND hash = $2', [who.userId, hash]);
        return same.length > 0 ? work(tx) : null;
    });
}

export async function signInWithPassword(
    db: Database,
    credentials: Credentials,
    before: string | undefined,
    request: RequestContext,
): Promise<TooSoon | { allowed: true; opened: { userId: string; value: string } | null }> {
    const attempt = await provePassword(db, credentials, request);
    if (!attempt.allowed) {
        return attempt;
    }

    const { proof, waits } = attempt;
    if (proof) {
        const { userId } = proof.who;
        const session = { userId, method: PASSWORD_METHOD, authenticatedAt: proof.authenticatedAt };
        const value = await whilePasswordStands(db, proof, tx => signIn(tx, session, before, request));
        if (value !== null) {
            return { allowed: true, opened: { userId, value } };
        }
    }
    await recordFailedSignIn(db, credentials.email, waits, request);
    return { allowed: true, opened: null };
}

export async function reauthenticateWithPassword(
    db: Database,
    { userId, sessionId }: SessionIdentity,
    password: string,
    request: RequestContext,
): Promise<TooSoon | { allowed: true; result: 'authenticated' | 'wrong-password' | 'session-over' }> {
    const [user] = await db.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
    const { email } = user!;
    const attempt = await provePassword(db, { email, password }, request);
    if (!attempt.allowed) {
        return attempt;
    }

    const { proof, waits } = attempt;
    if (proof?.who.userId !== userId) {
        await recordWaits(db, email, waits, request);
        return { allowed: true, result: 'wrong-password' };
    }
    const marked = await whilePasswordStands(db, proof, tx => markAuthenticated(tx, sessionId, proof.authenticatedAt, request.now));
    return { allowed: true, result: marked === null ? 'wrong-password' : marked ? 'authenticated' : 'session-over' };
}
