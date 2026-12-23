import type { UseCaseContext } from '#shared/use-cases/use-case-context';

export type Identity = { userId: string };

export type IdentityProof = {
    who: Identity | { issuer: string; subject: string };
    email?: string;
    /** absent when the provider does not say, which is not the same as false */
    emailVerified?: boolean;
    name?: string;
    authenticatedAt: Date;
};

export interface SignInAdapter<Answer> {
    readonly method: string;
    prove(answer: Answer): Promise<IdentityProof | null>;
}

export const contextOf = (identity: Identity, server: Pick<UseCaseContext, 'db' | 'keyring' | 'git' | 'client'>): UseCaseContext => ({
    ...server,
    workspaceId: '',
    userId: identity.userId,
});
