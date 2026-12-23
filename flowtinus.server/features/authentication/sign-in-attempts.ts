import { isIPv6 } from 'node:net';
import type { Database } from '#shared/database/database';

const FREE_ATTEMPTS = 5;
const FIRST_WAIT_S = 60;
const LONGEST_WAIT_S = 15 * 60;
const FORGOTTEN_AFTER_S = 24 * 60 * 60;
const ADDRESS_ATTEMPTS = 30;
const ADDRESS_WINDOW_S = 15 * 60;

export type SignInFrom = { email: string; address: string | null };
export type Attempt = { allowed: true } | { allowed: false; waitSeconds: number };

const ALLOWED: Attempt = { allowed: true };

async function emailKey(db: Database, email: string): Promise<string> {
    // lowered by the database, as the user is found: its rules and JavaScript's differ ("İ"), and each spelling would get its own count
    const [row] = await db.query<{ lowered: string }>('SELECT lower($1::text) AS lowered', [email]);
    return `email:${new Bun.CryptoHasher('sha256').update(row!.lowered).digest('hex')}`;
}

/** an IPv6 client is given a whole /64: counted by address, it would have a new count for each attempt */
function addressKey(address: string): string {
    if (!isIPv6(address)) {
        return `address:${address}`;
    }
    const [head = '', tail] = new URL(`http://[${address.replace(/%.*$/, '')}]`).hostname.slice(1, -1).split('::');
    const before = head.split(':').filter(Boolean);
    const after = (tail ?? '').split(':').filter(Boolean);
    const groups = tail === undefined ? before : [...before, ...Array<string>(8 - before.length - after.length).fill('0'), ...after];
    return `address:${groups.slice(0, 4).join(':')}::/64`;
}

/** `upsert` returns a row only when it counts the attempt, in one statement: attempts sent at once cannot all pass */
async function take(db: Database, now: Date, key: string, upsert: string, params: unknown[], openSql: string): Promise<Attempt> {
    if ((await db.query(upsert, [key, now, ...params])).length > 0) {
        return ALLOWED;
    }

    const [row] = await db.query<{ opens: Date }>(`SELECT ${openSql} AS opens FROM sign_in_attempts WHERE key = $1`, [key]);
    const waitMs = row ? new Date(row.opens).getTime() - now.getTime() : 0;
    return { allowed: false, waitSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
}

const takeForAddress = (db: Database, address: string, now: Date) =>
    take(
        db,
        now,
        addressKey(address),
        `INSERT INTO sign_in_attempts AS a (key, attempts, since) VALUES ($1, 1, $2)
         ON CONFLICT (key) DO UPDATE SET
           attempts = CASE WHEN a.since <= $2::timestamptz - $3 * interval '1 second' THEN 1 ELSE a.attempts + 1 END,
           since = CASE WHEN a.since <= $2::timestamptz - $3 * interval '1 second' THEN $2 ELSE a.since END
         WHERE a.attempts < $4 OR a.since <= $2::timestamptz - $3 * interval '1 second'
         RETURNING key`,
        [ADDRESS_WINDOW_S, ADDRESS_ATTEMPTS],
        `since + ${ADDRESS_WINDOW_S} * interval '1 second'`,
    );

const takeForEmail = async (db: Database, email: string, now: Date) =>
    take(
        db,
        now,
        await emailKey(db, email),
        `INSERT INTO sign_in_attempts AS a (key, attempts, since) VALUES ($1, 1, $2)
         ON CONFLICT (key) DO UPDATE SET
           attempts = CASE WHEN a.since <= $2::timestamptz - $3 * interval '1 second' THEN 1 ELSE a.attempts + 1 END,
           since = $2,
           blocked_until = CASE WHEN a.since > $2::timestamptz - $3 * interval '1 second' AND a.attempts + 1 >= $4
             THEN $2::timestamptz + least($5 * power(2, least(a.attempts + 1 - $4, 20)), $6) * interval '1 second' END
         WHERE a.blocked_until IS NULL OR a.blocked_until <= $2
         RETURNING key`,
        [FORGOTTEN_AFTER_S, FREE_ATTEMPTS, FIRST_WAIT_S, LONGEST_WAIT_S],
        'blocked_until',
    );

export async function takeAttempt(db: Database, { email, address }: SignInFrom, now: Date): Promise<Attempt> {
    await db.query(`DELETE FROM sign_in_attempts WHERE since <= $1::timestamptz - $2 * interval '1 second'`, [now, FORGOTTEN_AFTER_S]);
    const byAddress = address ? await takeForAddress(db, address, now) : ALLOWED;
    return byAddress.allowed ? takeForEmail(db, email, now) : byAddress;
}

/** the address keeps its other failures: one good sign-in must not clear the way to guess the rest */
export async function forgiveAttempts(db: Database, { email, address }: SignInFrom): Promise<void> {
    await db.query('DELETE FROM sign_in_attempts WHERE key = $1', [await emailKey(db, email)]);
    if (address) {
        await db.query('UPDATE sign_in_attempts SET attempts = greatest(attempts - 1, 0) WHERE key = $1', [addressKey(address)]);
    }
}
