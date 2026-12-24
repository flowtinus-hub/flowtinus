import { recordIdentityEvent } from '#features/audit/identity-events';
import { UserEmail, type UserStatus } from '#features/users/user';
import { userName } from '#features/users/user-name';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { linkIdentity, provenEmail, userLinkedTo } from './external-identities';
import { SignInRefused } from './identity';
import type { OidcProof } from './oidc';
import { isSetupOpen } from './setup';

type Owner = { userId: string; status: UserStatus; current: boolean };

/**
 * The user an identity nobody has signs in as, where the provider's settings allow one. The person is told the same
 * whoever has the email, so that nobody learns from the answer who is a user here; the audit has the reason.
 */
export async function userOfNewIdentity(tx: Database, proof: OidcProof, provider: OidcProvider, request: RequestContext): Promise<string> {
    if (!provider.linkByEmail && !provider.provision) {
        throw new SignInRefused('unknown-user');
    }

    const email = provenEmail(proof, provider);
    const owner = await ownerOf(tx, email, provider.id);
    const refuse = (refused: string): never => {
        throw new SignInRefused('unknown-user', { userId: owner?.userId, details: { refused, email } });
    };
    if (owner) {
        if (owner.status !== 'active') {
            return refuse(`email-${owner.status}`);
        }
        // another first sign-in of this identity ended meanwhile
        if ((await userLinkedTo(tx, proof.who)) === owner.userId) {
            return owner.userId;
        }
        if (!owner.current || !provider.linkByEmail) {
            return refuse('email-of-user');
        }
        const link = { who: proof.who, method: provider.id, userId: owner.userId, details: { by: 'email' } };
        await linkIdentity(tx, link, request);
        return owner.userId;
    }
    if (!provider.provision) {
        return refuse('email-of-nobody');
    }
    const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
    if (!UserEmail.safeParse(email).success || (provider.provisionDomains && !provider.provisionDomains.includes(domain))) {
        return refuse('email-not-taken');
    }
    // the first person of a server is its first server admin: a user made before would keep them from the setup
    if (await isSetupOpen(tx)) {
        return refuse('setup-open');
    }
    return provision(tx, proof, email, provider.id, request);
}

/**
 * Locked, and so as read here until the transaction ends. The email an invitation expects from this provider is the
 * invited user's too. One query: between two, a user made meanwhile would look like one who had the email before.
 */
async function ownerOf(tx: Database, email: string, method: string): Promise<Owner | null> {
    const [owner] = await tx.query<Owner>(
        `SELECT u.id AS "userId", u.status, lower(u.email) = lower($1) AS current FROM users u
          WHERE lower(u.email) = lower($1)
             OR EXISTS (SELECT 1 FROM user_emails e WHERE e.user_id = u.id AND lower(e.email) = lower($1))
             OR EXISTS (SELECT 1 FROM user_links l WHERE l.user_id = u.id AND l.kind = 'invitation'
                           AND l.provider_method = $2 AND lower(l.provider_email) = lower($1))
          ORDER BY current DESC LIMIT 1 FOR SHARE OF u`,
        [email, method],
    );
    return owner ?? null;
}

const nameOf = (said: string | undefined, email: string): string =>
    [said, email.slice(0, email.lastIndexOf('@'))].map(name => userName().safeParse(name).data).find(Boolean) ?? email.slice(0, 100);

async function provision(tx: Database, { who, name }: OidcProof, email: string, method: string, request: RequestContext): Promise<string> {
    const userId = crypto.randomUUID();
    await tx.query('INSERT INTO users (id, name, email) VALUES ($1, $2, $3)', [userId, nameOf(name, email), email]);
    const { client, now: at } = request;
    const target = { type: 'user', id: userId } as const;
    await recordIdentityEvent(tx, { action: 'user-provisioned', actor: { userId }, target, details: { method }, client, at });
    await linkIdentity(tx, { who, method, userId }, request);
    return userId;
}
