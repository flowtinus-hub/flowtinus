import type { Database } from '#shared/database/database';
import { PasswordAdapter, type PasswordProof } from './password';
import { markAuthenticated, openSession, type SessionIdentity } from './session';
import { forgiveAttempts, takeAttempt, type SignInFrom } from './sign-in-attempts';

type TooSoon = { allowed: false; waitSeconds: number };

async function provePassword(
    db: Database,
    { email, password, address }: SignInFrom & { password: string },
    now: () => Date,
): Promise<TooSoon | { allowed: true; proof: PasswordProof | null }> {
    const attempt = await takeAttempt(db, { email, address }, now());
    if (!attempt.allowed) {
        return attempt;
    }

    const proof = await new PasswordAdapter(db, now).prove({ email, password });
    if (proof) {
        await forgiveAttempts(db, { email, address });
    }
    return { allowed: true, proof };
}

/** null: the password proved was changed meanwhile */
async function whilePasswordStands<T>(db: Database, { who, hash }: PasswordProof, work: (tx: Database) => Promise<T>): Promise<T | null> {
    return db.transaction(async tx => {
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [who.userId]);
        // a statement of its own: one that waited for the lock would still see the hash from before the wait
        const same = await tx.query('SELECT 1 FROM user_passwords WHERE user_id = $1 AND hash = $2', [who.userId, hash]);
        return same.length > 0 ? work(tx) : null;
    });
}

export type PasswordSignIn = SignInFrom & { password: string; userAgent?: string };

export async function signInWithPassword(
    db: Database,
    { userAgent, ...credentials }: PasswordSignIn,
    now: () => Date,
): Promise<TooSoon | { allowed: true; opened: { userId: string; value: string } | null }> {
    const attempt = await provePassword(db, credentials, now);
    if (!attempt.allowed || !attempt.proof) {
        return attempt.allowed ? { allowed: true, opened: null } : attempt;
    }

    const { who, authenticatedAt } = attempt.proof;
    const session = { userId: who.userId, method: 'password', authenticatedAt, userAgent };
    const value = await whilePasswordStands(db, attempt.proof, tx => openSession(tx, session, now()));
    return { allowed: true, opened: value === null ? null : { userId: who.userId, value } };
}

export async function reauthenticateWithPassword(
    db: Database,
    { userId, sessionId }: SessionIdentity,
    { password, address }: { password: string; address: string | null },
    now: () => Date,
): Promise<TooSoon | { allowed: true; result: 'authenticated' | 'wrong-password' | 'session-over' }> {
    const [user] = await db.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
    const attempt = await provePassword(db, { email: user!.email, password, address }, now);
    if (!attempt.allowed) {
        return attempt;
    }

    const { proof } = attempt;
    if (proof?.who.userId !== userId) {
        return { allowed: true, result: 'wrong-password' };
    }
    const marked = await whilePasswordStands(db, proof, tx => markAuthenticated(tx, sessionId, proof.authenticatedAt));
    return { allowed: true, result: marked === null ? 'wrong-password' : marked ? 'authenticated' : 'session-over' };
}
