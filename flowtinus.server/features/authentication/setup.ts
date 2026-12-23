import { z } from 'zod';
import { recordIdentityEvent } from '#features/audit/identity-events';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { UseCaseFailure } from '#shared/use-cases/use-case-failure';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { plainText } from '#shared/use-cases/validate';
import type { Identity } from './identity';
import { setPassword } from './password';

const CODE_LENGTH = 24;
export const SETUP_CODE_MINUTES = 60;

// no I, L, O or U: the code may be read aloud or typed. 32 letters, so a byte picks each one as often as the others
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const hashOf = (code: string) => new Bun.CryptoHasher('sha256').update(code.toUpperCase().replace(/[^0-9A-Z]/g, '')).digest('hex');

const newCode = () =>
    [...crypto.getRandomValues(new Uint8Array(CODE_LENGTH))]
        .map(byte => ALPHABET[byte % ALPHABET.length])
        .join('')
        .replace(/(.{4})(?=.)/g, '$1-');

export async function isSetupOpen(db: Database): Promise<boolean> {
    return (await db.query('SELECT 1 FROM server_setup WHERE done_at IS NULL')).length > 0;
}

/** voids the code before it; null once the server has had a server admin */
export async function makeSetupCode(db: Database, now: Date): Promise<string | null> {
    const code = newCode();
    return db.transaction(async tx => {
        const made = await tx.query(
            `UPDATE server_setup SET code_hash = $1, code_expires_at = $2::timestamptz + $3::int * interval '1 minute'
              WHERE done_at IS NULL RETURNING only_row`,
            [hashOf(code), now, SETUP_CODE_MINUTES],
        );
        if (made.length === 0) {
            return null;
        }
        await recordIdentityEvent(tx, { action: 'setup-code-created', actor: 'command', at: now });
        return code;
    });
}

export const SetupCommand = z.object({
    code: plainText().trim().min(1, 'Required').max(100, 'Too long'),
    name: plainText().trim().min(1, 'Required').max(100, 'At most 100 characters'),
    email: plainText().trim().min(1, 'Required').max(320, 'Too long').pipe(z.email('Not an email')),
    password: plainText().min(1, 'Required'),
});

type FirstServerAdmin = z.output<typeof SetupCommand>;

export async function setUpServer(db: Database, admin: FirstServerAdmin, request: RequestContext): Promise<UseCaseResult<Identity>> {
    try {
        const made = await db.transaction(tx => useCode(tx, admin, request));
        if (made) {
            return success(made);
        }
    } catch (error) {
        if (!(error instanceof UseCaseFailure)) {
            throw error;
        }
        await recordRefusal(db, Object.keys(error.error.fields ?? {}).join(', '), request);
        return { ok: false, error: error.error };
    }

    if (!(await isSetupOpen(db))) {
        return fail('conflict', 'This server is already set up.');
    }
    await recordRefusal(db, 'code', request);
    const message = 'This code is wrong, used or expired. Make a new one on the server.';
    return fail('forbidden', message, { code: message });
}

const recordRefusal = (db: Database, refused: string, { client, now }: RequestContext) =>
    recordIdentityEvent(db, { action: 'setup', result: 'failure', actor: 'unknown', details: { refused }, client, at: now });

/** null: the code is not good. A refusal after it is taken is thrown: the rollback gives the code back */
async function useCode(tx: Database, admin: FirstServerAdmin, { client, now }: RequestContext): Promise<Identity | null> {
    const taken = await tx.query(
        `UPDATE server_setup SET code_hash = NULL, code_expires_at = NULL
          WHERE done_at IS NULL AND code_hash = $1 AND code_expires_at > $2 RETURNING only_row`,
        [hashOf(admin.code), now],
    );
    if (taken.length === 0) {
        return null;
    }

    const userId = crypto.randomUUID();
    const added = await tx.query(
        'INSERT INTO users (id, name, email, is_admin) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING RETURNING id',
        [userId, admin.name, admin.email],
    );
    if (added.length === 0) {
        throw new UseCaseFailure('conflict', 'A user already has this email.', { email: 'Already in use' });
    }
    const withPassword = await setPassword(tx, userId, admin.password);
    if (!withPassword.ok) {
        const { code, message, fields } = withPassword.error;
        throw new UseCaseFailure(code, message, fields);
    }
    await recordIdentityEvent(tx, { action: 'setup', actor: { userId }, target: { type: 'user', id: userId }, client, at: now });
    return { userId };
}
