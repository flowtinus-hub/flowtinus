import { recordIdentityEvent } from '#features/audit/identity-events';
import type { SessionConfig, SessionLimits } from '#shared/config/session-limits';
import { methodIds, type SignInMethods } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import type { Identity } from './identity';
import { hashOfSecret, newSecretValue } from './secret-value';

const DAY_MS = 24 * 60 * 60 * 1000;

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
const oldestAlive = (limits: SessionLimits, now: Date) => [daysBefore(now, limits.idleDays), daysBefore(now, limits.maxDays)];

const RECENT_MS = 10 * 60_000;

export const isRecent = (authenticatedAt: Date | null | undefined, now: Date) =>
    Boolean(authenticatedAt) && now.getTime() - authenticatedAt!.getTime() <= RECENT_MS;

/** a provider's clock may be ahead: a session is never authenticated in the future, where it would stay recent for longer */
const notAfter = (now: Date, at: Date) => new Date(Math.min(at.getTime(), now.getTime()));

export type NewSession = Identity & { method: string; authenticatedAt?: Date };
export type SessionIdentity = Identity & { sessionId: string; authenticatedAt: Date | null };

export async function openSession(
    db: Database,
    { userId, method, authenticatedAt }: NewSession,
    { client, now }: RequestContext,
): Promise<string> {
    const value = newSecretValue();
    await db.query(
        `INSERT INTO sessions (id, user_id, token_hash, method, authenticated_at, created_at, last_used_at, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
        [
            crypto.randomUUID(),
            userId,
            hashOfSecret(value),
            method,
            authenticatedAt ? notAfter(now, authenticatedAt) : null,
            now,
            client.browser,
        ],
    );
    return value;
}

export async function findSession(db: Database, value: string, { limits, now, methods }: SessionConfig): Promise<SessionIdentity | null> {
    const [row] = await db.query<{ id: string; user_id: string; method: string; authenticated_at: Date | null }>(
        `SELECT s.id, s.user_id, s.method, s.authenticated_at FROM sessions s JOIN users u ON u.id = s.user_id AND u.status = 'active'
          WHERE s.token_hash = $1 AND s.last_used_at > $2 AND s.created_at > $3`,
        [hashOfSecret(value), ...oldestAlive(limits, now())],
    );
    // a process with the configuration from before may still open one of a method taken out
    if (!row || !methodIds(methods).includes(row.method)) {
        return null;
    }
    return { userId: row.user_id, sessionId: row.id, authenticatedAt: row.authenticated_at && new Date(row.authenticated_at) };
}

/** false: the session ended meanwhile. The user's row is locked first, and stays so */
export async function lockSessionUser(tx: Database, { userId, sessionId }: SessionIdentity): Promise<boolean> {
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    return (await tx.query('SELECT 1 FROM sessions WHERE id = $1', [sessionId])).length > 0;
}

export async function renewSession(db: Database, sessionId: string, now: Date): Promise<void> {
    await db.query('UPDATE sessions SET last_used_at = $2 WHERE id = $1', [sessionId, now]);
}

/** false: the session ended while the person was proving who they are */
export async function markAuthenticated(db: Database, sessionId: string, authenticatedAt: Date, now: Date): Promise<boolean> {
    const rows = await db.query('UPDATE sessions SET authenticated_at = $2, last_used_at = $3 WHERE id = $1 RETURNING id', [
        sessionId,
        notAfter(now, authenticatedAt),
        now,
    ]);
    return rows.length > 0;
}

export type SessionView = {
    id: string;
    current: boolean;
    method: string;
    userAgent: string | null;
    createdAt: string;
    lastUsedAt: string;
};

export async function listSessions(
    db: Database,
    { userId, sessionId }: SessionIdentity,
    limits: SessionLimits,
    now: Date,
): Promise<SessionView[]> {
    const rows = await db.query<{ id: string; method: string; user_agent: string | null; created_at: Date; last_used_at: Date }>(
        `SELECT id, method, user_agent, created_at, last_used_at FROM sessions
          WHERE user_id = $1 AND last_used_at > $2 AND created_at > $3
          ORDER BY id = $4 DESC, last_used_at DESC, id`,
        [userId, ...oldestAlive(limits, now), sessionId],
    );
    return rows.map(row => ({
        id: row.id,
        current: row.id === sessionId,
        method: row.method,
        userAgent: row.user_agent,
        createdAt: new Date(row.created_at).toISOString(),
        lastUsedAt: new Date(row.last_used_at).toISOString(),
    }));
}

type Which = { only: string } | { except: string; methods?: string[] } | 'all';

function chosen(which: Which): { ids: string; id: string | null; methods?: string[] } {
    if (which === 'all') {
        return { ids: 'id IS DISTINCT FROM', id: null };
    }
    return 'only' in which ? { ids: 'id =', id: which.only } : { ids: 'id IS DISTINCT FROM', id: which.except, methods: which.methods };
}

export async function endSessions(db: Database, userId: string, which: Which, request: RequestContext, by = userId): Promise<number> {
    const { ids, id, methods } = chosen(which);
    return db.transaction(async tx => {
        const ended = await tx.query(
            `DELETE FROM sessions WHERE user_id = $1 AND ${ids} $2::uuid
                AND ($3::text IS NULL OR method = ANY(string_to_array($3, ','))) RETURNING id`,
            [userId, id, methods?.join(',') ?? null],
        );
        for (const _ of ended) {
            await recordSessionEnded(tx, { of: userId, by }, request);
        }
        return ended.length;
    });
}

/** the user's row is locked first, as everywhere: of two processes starting together, one ends each session */
export async function endSessionsOfRemovedMethods(db: Database, methods: SignInMethods, limits: SessionLimits, now: Date): Promise<number> {
    await dropExpiredSessions(db, limits, now);
    const configured = methodIds(methods);
    const open = await db.query<{ userId: string; method: string }>('SELECT DISTINCT user_id AS "userId", method FROM sessions');
    let ended = 0;
    for (const { userId, method } of open.filter(session => !configured.includes(session.method))) {
        await db.transaction(async tx => {
            await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
            for (const _ of await tx.query('DELETE FROM sessions WHERE user_id = $1 AND method = $2 RETURNING id', [userId, method])) {
                const target = { type: 'user', id: userId } as const;
                await recordIdentityEvent(tx, { action: 'session-ended', actor: 'command', target, details: { method }, at: now });
                ended += 1;
            }
        });
    }
    return ended;
}

export const recordSessionEnded = (db: Database, { of, by }: { of: string; by: string }, { client, now }: RequestContext) =>
    recordIdentityEvent(db, { action: 'session-ended', actor: { userId: by }, target: { type: 'user', id: of }, client, at: now });

export async function endSession(db: Database, value: string): Promise<Identity | null> {
    const [row] = await db.query<{ user_id: string }>('DELETE FROM sessions WHERE token_hash = $1 RETURNING user_id', [
        hashOfSecret(value),
    ]);
    return row ? { userId: row.user_id } : null;
}

export async function dropExpiredSessions(db: Database, limits: SessionLimits, now: Date): Promise<void> {
    await db.query('DELETE FROM sessions WHERE last_used_at <= $1 OR created_at <= $2', oldestAlive(limits, now));
}
