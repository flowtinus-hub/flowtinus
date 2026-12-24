import type { Database } from '#shared/database/database';
import { hashOfSecret, newSecretValue } from './secret-value';

export const EMERGENCY_SESSION_MINUTES = 60;

/** apart from the sessions of `session.ts`: nothing that looks for one of those finds it */
export type EmergencySession = { sessionId: string; userId: string; expiresAt: Date };

/** null: the link is not good. Of two uses at once, the second waits for the first and finds the link gone */
export async function openEmergencySession(db: Database, linkHash: string, now: Date): Promise<string | null> {
    const value = newSecretValue();
    const opened = await db.query(
        `UPDATE emergency_recovery SET link_hash = NULL, session_id = $3, session_hash = $4,
                expires_at = $2::timestamptz + $5::int * interval '1 minute'
          WHERE link_hash = $1 AND expires_at > $2 RETURNING session_id`,
        [linkHash, now, crypto.randomUUID(), hashOfSecret(value), EMERGENCY_SESSION_MINUTES],
    );
    return opened.length > 0 ? value : null;
}

export async function findEmergencySession(db: Database, value: string, now: Date): Promise<EmergencySession | null> {
    const [row] = await db.query<{ session_id: string; user_id: string; expires_at: Date }>(
        'SELECT session_id, user_id, expires_at FROM emergency_recovery WHERE session_hash = $1 AND expires_at > $2',
        [hashOfSecret(value), now],
    );
    return row ? { sessionId: row.session_id, userId: row.user_id, expiresAt: new Date(row.expires_at) } : null;
}

/** true: open, and so until the transaction ends */
export const emergencySessionStands = async (tx: Database, sessionId: string, now: Date): Promise<boolean> =>
    (await tx.query('SELECT 1 FROM emergency_recovery WHERE session_id = $1 AND expires_at > $2 FOR SHARE', [sessionId, now])).length > 0;

export async function endEmergencySession(db: Database, value: string): Promise<void> {
    await db.query('DELETE FROM emergency_recovery WHERE session_hash = $1', [hashOfSecret(value)]);
}
