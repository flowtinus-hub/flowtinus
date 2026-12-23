import { useResource } from '@/data/use-resource';
import { api, type ApiResult } from '@/lib/api';

export type SignInProvider = { id: string; name: string };

export type SignInMethods = { password: boolean; providers: SignInProvider[] };

export const getSignInMethods = () => api<SignInMethods>('/auth/methods');

/** `method`: of the provider it signs in through; `name`: the provider's */
export type LinkedIdentity = { id: string; method: string; name: string; linkedAt: Date };

export type OwnMethods = { password: boolean; identities: LinkedIdentity[] };

/** those of the server the user has */
export async function getOwnMethods(): Promise<ApiResult<OwnMethods>> {
    type Dto = { password: boolean; identities: (Omit<LinkedIdentity, 'linkedAt'> & { linkedAt: string })[] };
    const result = await api<Dto>('/auth/own-methods');
    if (!result.ok) {
        return result;
    }
    const { password, identities } = result.value;
    return { ok: true, value: { password, identities: identities.map(dto => ({ ...dto, linkedAt: new Date(dto.linkedAt) })) } };
}

export const unlinkIdentity = (id: string) => api(`/auth/identities/${id}`, { method: 'DELETE' });

/** the address of the provider to go to, for someone already signed in */
export const startFromSession = (what: 'link' | 'reauthenticate', provider: string, next?: string) =>
    api<{ url: string }>(`/auth/oidc/${provider}/${what}`, { method: 'POST', body: { next } });

export const useSignInMethods = () => useResource('sign-in-methods', getSignInMethods);

export function useProviders(): SignInProvider[] {
    const { state } = useSignInMethods();
    return state.status === 'ready' ? state.value.providers : [];
}

export type SignInStart =
    | { purpose: 'sign-in'; next: string }
    | { purpose: 'invitation' | 'recovery'; token: string }
    | { purpose: 'setup'; code: string; name: string; email: string };

/** the address of the provider to go to */
export const startSignIn = (provider: string, start: SignInStart) =>
    api<{ url: string }>(`/auth/oidc/${provider}/start`, { method: 'POST', body: start });

const REFUSED: Record<string, string> = {
    cancelled: 'You did not finish signing in at the provider.',
    expired: 'This sign-in took too long, was already used or was started in another browser. Try again.',
    failed: 'The answer of the provider was not accepted. Try again, and tell a server admin if it happens again.',
    unavailable: 'The provider does not answer as it should. Try again in a moment.',
    'unknown-user':
        'Nobody who may enter this server has this identity. If you were invited, open the link you got. If you already have a user here, sign in another way and link this identity in your profile, or ask a server admin for an access recovery link.',
    'identity-taken': 'This identity is already of another user of this server.',
    'email-missing': 'The provider did not say your email, which is needed to know you by. Ask a server admin for help.',
    'email-unverified': 'The provider does not say that your email there is verified, so it does not prove who you are here.',
    'email-mismatch':
        'Your email at the provider is not the one invited. If it should be, ask a server admin to fill in your email at the provider: you get a new link.',
    'link-void': 'This link was used, replaced or it expired. Ask a server admin for a new one.',
    'code-void': 'The setup code was used, replaced or it expired. Make a new one on the server.',
    'email-taken': 'Another user already has this email.',
    'setup-over': 'This server is already set up.',
    'session-changed': 'Your session here ended or changed meanwhile. Try again from the page you were on.',
    'not-recent': 'Too long since you confirmed it was you. Try again.',
    'another-identity': 'You signed in there with an identity that is not linked to you here. Use one of yours.',
    'authentication-time-missing':
        'The provider does not say when you authenticated, so it cannot confirm it is you now. Use another of your ways to sign in, or ask a server admin for help.',
    'authentication-not-new':
        'The provider did not make you authenticate again, or its clock is wrong. Use another of your ways to sign in, or sign out there and try again.',
};

export const refusalText = (reason: string | null) =>
    reason === null ? '' : Object.hasOwn(REFUSED, reason) ? REFUSED[reason]! : 'The sign-in was refused. Try again.';
