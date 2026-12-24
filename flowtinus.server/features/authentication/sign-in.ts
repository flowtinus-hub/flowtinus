import { recordIdentityEvent, type IdentityEvent } from '#features/audit/identity-events';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { endEmergencySession } from './emergency-session';
import { endSession, openSession, recordSessionEnded, type NewSession } from './session';
import type { Counted } from './sign-in-attempts';

export async function signIn(db: Database, session: NewSession, before: string | undefined, request: RequestContext): Promise<string> {
    const { client, now } = request;
    return db.transaction(async tx => {
        const ended = before ? await endSession(tx, before) : null;
        if (ended) {
            await recordSessionEnded(tx, { of: ended.userId, by: session.userId }, request);
        }
        if (before) {
            await endEmergencySession(tx, before);
        }
        const value = await openSession(tx, session, request);
        const actor = { userId: session.userId };
        await recordIdentityEvent(tx, { action: 'sign-in', actor, details: { method: session.method }, client, at: now });
        return value;
    });
}

export async function recordFailedSignIn(db: Database, email: string, waits: Counted[], request: RequestContext): Promise<void> {
    await db.transaction(async tx => {
        const { client, now } = request;
        const target = await userOf(tx, email);
        await recordIdentityEvent(tx, { action: 'sign-in', result: 'failure', actor: 'unknown', target, client, at: now });
        await recordWaits(tx, email, waits, request);
    });
}

export async function recordWaits(db: Database, email: string | null, waits: Counted[], { client, now }: RequestContext): Promise<void> {
    for (const counted of waits) {
        await recordIdentityEvent(db, {
            action: 'sign-in-wait',
            result: 'failure',
            actor: 'unknown',
            target: counted === 'email' && email !== null ? await userOf(db, email) : undefined,
            details: { counted },
            client,
            at: now,
        });
    }
}

/** none for an email no user has, which is recorded nowhere: people type their password there by mistake */
async function userOf(db: Database, email: string): Promise<IdentityEvent['target']> {
    const [user] = await db.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1)', [email]);
    return user && { type: 'user', id: user.id };
}

export async function signOut(db: Database, value: string, { client, now }: RequestContext): Promise<void> {
    await db.transaction(async tx => {
        await endEmergencySession(tx, value);
        const actor = await endSession(tx, value);
        if (actor) {
            await recordIdentityEvent(tx, { action: 'sign-out', actor, client, at: now });
        }
    });
}
