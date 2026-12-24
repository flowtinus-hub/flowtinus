import type { Database } from '#shared/database/database';
import type { UseCaseContext } from '#shared/use-cases/use-case-context';
import type { UseCaseResult } from '#shared/use-cases/use-case-result';

export type Identity = { userId: string };

export type ExternalIdentity = { issuer: string; subject: string };

export type IdentityProof = {
    who: Identity | ExternalIdentity;
    email?: string;
    /** absent when the provider does not say, which is not the same as false */
    emailVerified?: boolean;
    name?: string;
    /** absent when the provider does not say: the person may have authenticated there days ago */
    authenticatedAt?: Date;
};

export interface SignInAdapter<Answer> {
    readonly method: string;
    prove(answer: Answer): Promise<IdentityProof | null>;
}

/** what a user comes to sign in with, by an invitation, a recovery or the setup */
export type NewSignInMethod<User extends { id: string } = { id: string }> = {
    method: string;
    authenticatedAt?: Date;
    /** a refusal, returned or thrown, comes before anything is written */
    give(tx: Database, user: User): Promise<UseCaseResult<unknown>>;
};

export type SignInRefusal =
    | 'cancelled'
    | 'expired'
    | 'failed'
    | 'unavailable'
    | 'unknown-user'
    | 'identity-taken'
    | 'email-missing'
    | 'email-unverified'
    | 'email-mismatch'
    | 'link-void'
    | 'code-void'
    | 'email-taken'
    | 'setup-over'
    | 'session-changed'
    | 'not-recent'
    | 'another-identity'
    | 'authentication-time-missing'
    | 'authentication-not-new';

export class SignInRefused extends Error {
    constructor(
        readonly reason: SignInRefusal,
        /** `details.refused` tells the audit more than the person is told */
        readonly about: { userId?: string; details?: Record<string, string> } = {},
    ) {
        super(`Sign-in refused: ${reason}`);
    }
}

export const contextOf = (identity: Identity, server: Pick<UseCaseContext, 'db' | 'keyring' | 'git' | 'client'>): UseCaseContext => ({
    ...server,
    workspaceId: '',
    userId: identity.userId,
});
