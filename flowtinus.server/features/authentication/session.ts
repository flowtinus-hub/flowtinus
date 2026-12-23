import type { SessionLimits } from '#shared/config/session-limits';
import type { Database } from '#shared/database/database';
import type { Identity } from './identity';

const DAY_MS = 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 60_000;

const hashOf = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex');

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
const oldestAlive = (limits: SessionLimits, now: Date) => [daysBefore(now, limits.idleDays), daysBefore(now, limits.maxDays)];

export type NewSession = Identity & { method: string; authenticatedAt: Date };

export async function openSession(db: Database, { userId, method, authenticatedAt }: NewSession, now: Date): Promise<string> {
    const value = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    await db.query(
        `INSERT INTO sessions (id, user_id, token_hash, method, authenticated_at, created_at, last_used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [crypto.randomUUID(), userId, hashOf(value), method, authenticatedAt, now],
    );
    return value;
}

export async function findSession(db: Database, value: string, limits: SessionLimits, now: Date): Promise<Identity | null> {
    const [row] = await db.query<{ id: string; user_id: string; last_used_at: Date }>(
        'SELECT id, user_id, last_used_at FROM sessions WHERE token_hash = $1 AND last_used_at > $2 AND created_at > $3',
        [hashOf(value), ...oldestAlive(limits, now)],
    );
    if (!row) {
        return null;
    }

    if (now.getTime() - new Date(row.last_used_at).getTime() >= TOUCH_EVERY_MS) {
        await db.query('UPDATE sessions SET last_used_at = $2 WHERE id = $1', [row.id, now]);
    }
    return { userId: row.user_id };
}

export async function endSession(db: Database, value: string): Promise<Identity | null> {
    const [row] = await db.query<{ user_id: string }>('DELETE FROM sessions WHERE token_hash = $1 RETURNING user_id', [hashOf(value)]);
    return row ? { userId: row.user_id } : null;
}

export async function dropExpiredSessions(db: Database, limits: SessionLimits, now: Date): Promise<void> {
    await db.query('DELETE FROM sessions WHERE last_used_at <= $1 OR created_at <= $2', oldestAlive(limits, now));
}
