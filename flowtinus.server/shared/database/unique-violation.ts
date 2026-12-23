import type { Database } from './database';

const TRIES = 10;

/** Bun.sql says Postgres' code in `errno`, PGlite in `code` */
function isUniqueViolation(error: unknown): boolean {
    const { errno, code } = (error ?? {}) as { errno?: unknown; code?: unknown };
    return errno === '23505' || code === '23505';
}

/** a transaction beaten to an email, a handle or an identity starts again, and sees who has it now. `work` changes nothing else */
export async function transactionAgainIfBeaten<T>(db: Database, work: (tx: Database) => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries++) {
        try {
            return await db.transaction(work);
        } catch (error) {
            if (tries === TRIES || !isUniqueViolation(error)) {
                throw error;
            }
        }
    }
}
