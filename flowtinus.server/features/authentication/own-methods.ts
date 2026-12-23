import { recordIdentityEvent } from '#features/audit/identity-events';
import { takes, type OidcProvider, type SignInMethods } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { hasPassword } from './password';
import { endSessions, type SessionIdentity } from './session';

type LinkedIdentity = { id: string; issuer: string; method: string; linkedAt: Date };

export type UsableMethods = { password: boolean; identities: { id: string; provider: OidcProvider; linkedAt: Date }[] };

const linkedIdentities = async (db: Database, userId: string): Promise<LinkedIdentity[]> =>
    (
        await db.query<LinkedIdentity>(
            'SELECT id, issuer, method, created_at AS "linkedAt" FROM external_identities WHERE user_id = $1 ORDER BY created_at, id',
            [userId],
        )
    ).map(identity => ({ ...identity, linkedAt: new Date(identity.linkedAt) }));

/** the ways the user can sign in to this server as it is configured now */
export async function usableMethods(db: Database, userId: string, methods: SignInMethods): Promise<UsableMethods> {
    const identities = (await linkedIdentities(db, userId)).flatMap(({ id, linkedAt, ...identity }) => {
        const through = methods.providers.filter(provider => takes(provider, identity));
        const provider = through.find(({ id: method }) => method === identity.method) ?? through[0];
        return provider ? [{ id, provider, linkedAt }] : [];
    });
    return { password: methods.password && (await hasPassword(db, userId)), identities };
}

/** null: the session ended meanwhile. The user's row stays locked: of two at once, the second counts what the first left */
export async function unlinkIdentity(
    db: Database,
    { userId, sessionId }: SessionIdentity,
    id: string,
    methods: SignInMethods,
    request: RequestContext,
): Promise<UseCaseResult<{ endedSessions: number }> | null> {
    return db.transaction(async tx => {
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
        if ((await tx.query('SELECT 1 FROM sessions WHERE id = $1', [sessionId])).length === 0) {
            return null;
        }
        const identity = (await linkedIdentities(tx, userId)).find(linked => linked.id === id);
        if (!identity) {
            return fail('not-found', 'This identity is not linked to you.');
        }
        const { password, identities } = await usableMethods(tx, userId, methods);
        if (!password && identities.every(usable => usable.id === id)) {
            return fail('conflict', 'This is your last way to sign in here: add another first.');
        }

        await tx.query('DELETE FROM external_identities WHERE id = $1', [id]);
        const { client, now: at } = request;
        const target = { type: 'user', id: userId } as const;
        const details = { method: identity.method };
        await recordIdentityEvent(tx, { action: 'identity-unlinked', actor: { userId }, target, details, client, at });
        const through = methods.providers.filter(provider => takes(provider, identity)).map(provider => provider.id);
        const endedSessions = await endSessions(tx, userId, { except: sessionId, methods: [identity.method, ...through] }, request);
        return success({ endedSessions });
    });
}
