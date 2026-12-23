import { readFileSync } from 'node:fs';
import { PASSWORD_METHOD } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import type { Identity, IdentityProof, NewSignInMethod, SignInAdapter } from './identity';

const MIN = 15;
const MAX = 128;

// the entries of 15 characters or more of SecLists' two top-million lists (github.com/danielmiessler/SecLists, MIT)
const COMMON = new Set(
    readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
        .split(/\r?\n/)
        .filter(Boolean),
);

// the same text typed on another keyboard or system may come in other code points
const normalized = (password: string) => password.normalize('NFKC');

const lengthOf = (password: string) => [...password].length;

function passwordIssue(password: string): string | null {
    const length = lengthOf(password);
    if (length < MIN || length > MAX) {
        return `Use ${MIN} to ${MAX} characters: a few words are fine.`;
    }

    return COMMON.has(password.toLowerCase()) ? 'This is a common password: pick another.' : null;
}

export async function setPassword(db: Database, userId: string, password: string): Promise<UseCaseResult<{ userId: string }>> {
    const text = normalized(password);
    const issue = passwordIssue(text);
    if (issue) {
        return fail('validation', issue, { password: issue });
    }

    await db.query(
        `INSERT INTO user_passwords (user_id, hash) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET hash = EXCLUDED.hash, changed_at = now()`,
        [userId, await Bun.password.hash(text, 'argon2id')],
    );
    return success({ userId });
}

export const hasPassword = async (db: Database, userId: string): Promise<boolean> =>
    (await db.query('SELECT 1 FROM user_passwords WHERE user_id = $1', [userId])).length > 0;

export const newPassword = (password: string, now: Date): NewSignInMethod => ({
    method: PASSWORD_METHOD,
    authenticatedAt: now,
    give: (tx, { id }) => setPassword(tx, id, password),
});

let unknownUserHash: Promise<string> | undefined;

export type PasswordProof = IdentityProof & { who: Identity; hash: string; authenticatedAt: Date };

export class PasswordAdapter implements SignInAdapter<{ email: string; password: string }> {
    readonly method = PASSWORD_METHOD;

    constructor(
        private readonly db: Database,
        private readonly now: () => Date,
    ) {}

    async prove({ email, password }: { email: string; password: string }): Promise<PasswordProof | null> {
        const text = normalized(password);
        const [row] = await this.db.query<{ id: string; hash: string }>(
            "SELECT u.id, p.hash FROM users u JOIN user_passwords p ON p.user_id = u.id WHERE lower(u.email) = lower($1) AND u.status = 'active'",
            [email],
        );
        // verified against a hash no user has too: an unknown email must not answer sooner
        unknownUserHash ??= Bun.password.hash(crypto.randomUUID(), 'argon2id');
        const fallback = await unknownUserHash;
        const matches = await Bun.password.verify(lengthOf(text) > MAX ? '' : text, row?.hash ?? fallback);
        return row && matches ? { who: { userId: row.id }, hash: row.hash, authenticatedAt: this.now() } : null;
    }
}
