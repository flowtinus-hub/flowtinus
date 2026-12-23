import { recordIdentityEvent } from '#features/audit/identity-events';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { success } from '#shared/use-cases/use-case-result';
import { SignInRefused, type ExternalIdentity, type NewSignInMethod } from './identity';
import type { OidcProof } from './oidc';

export async function userLinkedTo(db: Database, { issuer, subject }: ExternalIdentity): Promise<string | null> {
    const [row] = await db.query<{ user_id: string }>('SELECT user_id FROM external_identities WHERE issuer = $1 AND subject = $2', [
        issuer,
        subject,
    ]);
    return row?.user_id ?? null;
}

export async function linkedMethods(db: Database, userId: string): Promise<string[]> {
    return (await db.query<{ method: string }>('SELECT DISTINCT method FROM external_identities WHERE user_id = $1', [userId])).map(
        row => row.method,
    );
}

/** the same identity may come through a provider whose id changed */
export const cameThrough = (db: Database, { issuer, subject }: ExternalIdentity, method: string) =>
    db.query('UPDATE external_identities SET method = $3 WHERE issuer = $1 AND subject = $2 AND method <> $3', [issuer, subject, method]);

/** the database lets one user have it: of two at once, the second waits for the first and is refused */
async function linkIdentity(tx: Database, who: ExternalIdentity, method: string, userId: string, { client, now }: RequestContext) {
    const added = await tx.query(
        `INSERT INTO external_identities (issuer, subject, user_id, method, created_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (issuer, subject) DO NOTHING RETURNING user_id`,
        [who.issuer, who.subject, userId, method, now],
    );
    if (added.length > 0) {
        const target = { type: 'user', id: userId } as const;
        await recordIdentityEvent(tx, { action: 'identity-linked', actor: { userId }, target, details: { method }, client, at: now });
    } else if ((await userLinkedTo(tx, who)) !== userId) {
        throw new SignInRefused('identity-taken', { userId });
    }
}

export const newIdentity = (
    { who, authenticatedAt }: OidcProof,
    { id: method }: OidcProvider,
    request: RequestContext,
): NewSignInMethod => ({
    method,
    authenticatedAt,
    give: async (tx, { id }) => success(await linkIdentity(tx, who, method, id, request)),
});

export type InvitedUser = { id: string; email: string; providerMethod: string | null; providerEmail: string | null };

/** the invitation is the person's when the provider proves the email it was made for */
export function invitedIdentity(proof: OidcProof, provider: OidcProvider, request: RequestContext): NewSignInMethod<InvitedUser> {
    const identity = newIdentity(proof, provider, request);
    return {
        ...identity,
        give: async (tx, user) => {
            await refuseUnlessInvited(tx, proof, provider, user);
            return identity.give(tx, user);
        },
    };
}

async function refuseUnlessInvited(tx: Database, proof: OidcProof, provider: OidcProvider, user: InvitedUser): Promise<void> {
    const { email, emailVerified } = proof;
    if (email === undefined) {
        throw new SignInRefused('email-missing', { userId: user.id });
    }
    if (!(emailVerified ?? provider.trustEmailWhenUnverifiedClaimMissing)) {
        const details = { email, emailVerified: emailVerified === undefined ? 'missing' : 'false' };
        throw new SignInRefused('email-unverified', { userId: user.id, details });
    }
    const expected = user.providerMethod === provider.id ? user.providerEmail : user.email;
    const [match] = await tx.query<{ same: boolean }>('SELECT lower($1::text) = lower($2::text) AS same', [email, expected]);
    if (!match!.same) {
        throw new SignInRefused('email-mismatch', { userId: user.id, details: { email } });
    }
}
