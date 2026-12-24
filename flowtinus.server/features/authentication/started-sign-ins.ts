import type { Database } from '#shared/database/database';
import { pgJson } from '#shared/database/jsonb';
import type { OidcChecks } from './oidc';
import { hashOfSecret } from './secret-value';

export const STARTED_MINUTES = 10;

/** asked for inside a session, which goes on. `next`: the page to go back to, when it was not left open */
export type FromSession = { kind: 'link' | 'reauthentication'; userId: string; sessionId: string; startedAt: string; next?: string };

/** asked for inside an emergency session, to recover its user's access */
export type FromEmergency = { kind: 'emergency'; userId: string; sessionId: string };

/** what the sign-in is for. The link's token and the setup code are kept as their hashes, as in their own tables */
export type SignInPurpose =
    | FromSession
    | FromEmergency
    | { kind: 'sign-in'; next: string }
    | { kind: 'invitation' | 'recovery'; linkHash: string }
    | { kind: 'setup'; codeHash: string; name: string; email: string };

export const isFromSession = (purpose: SignInPurpose): purpose is FromSession =>
    purpose.kind === 'link' || purpose.kind === 'reauthentication';

type Started = { method: string; browser: string; checks: OidcChecks; purpose: SignInPurpose };

export async function keepStarted(db: Database, { method, browser, checks, purpose }: Started, now: Date): Promise<void> {
    await db.query('DELETE FROM started_sign_ins WHERE expires_at <= $1', [now]);
    await db.query(
        `INSERT INTO started_sign_ins (state_hash, browser_hash, method, nonce, code_verifier, purpose, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7::timestamptz + $8::int * interval '1 minute')`,
        [
            hashOfSecret(checks.state),
            hashOfSecret(browser),
            method,
            checks.nonce,
            checks.codeVerifier,
            pgJson(purpose),
            now,
            STARTED_MINUTES,
        ],
    );
}

/** once: of two returns at the same time, one finds it */
export async function takeStarted(
    db: Database,
    { method, browser, state }: { method: string; browser: string; state: string },
    now: Date,
): Promise<{ checks: OidcChecks; purpose: SignInPurpose } | null> {
    const [row] = await db.query<{ nonce: string; code_verifier: string; purpose: SignInPurpose }>(
        `DELETE FROM started_sign_ins WHERE state_hash = $1 AND browser_hash = $2 AND method = $3 AND expires_at > $4
         RETURNING nonce, code_verifier, purpose`,
        [hashOfSecret(state), hashOfSecret(browser), method, now],
    );
    return row ? { checks: { state, nonce: row.nonce, codeVerifier: row.code_verifier }, purpose: row.purpose } : null;
}
