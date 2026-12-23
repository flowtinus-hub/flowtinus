import { useResource } from '@/data/use-resource';
import { api } from '@/lib/api';

export type SignInProvider = { id: string; name: string };

export type SignInMethods = { password: boolean; providers: SignInProvider[] };

export const getSignInMethods = () => api<SignInMethods>('/auth/methods');

/** those of the server the user has */
export const getOwnMethods = () => api<SignInMethods>('/auth/own-methods');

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
        'Nobody who may enter this server has this identity. Ask a server admin for an invitation, or for an access recovery link if you already have a user here.',
    'identity-taken': 'This identity is already of another user of this server.',
    'email-missing': 'The provider did not say your email, which must be the one invited. Ask a server admin for help.',
    'email-unverified': 'The provider does not say that your email there is verified, so it does not prove the invitation is yours.',
    'email-mismatch':
        'Your email at the provider is not the one invited. If it should be, ask a server admin to fill in your email at the provider: you get a new link.',
    'link-void': 'This link was used, replaced or it expired. Ask a server admin for a new one.',
    'code-void': 'The setup code was used, replaced or it expired. Make a new one on the server.',
    'email-taken': 'Another user already has this email.',
    'setup-over': 'This server is already set up.',
};

export const refusalText = (reason: string | null) =>
    reason === null ? '' : Object.hasOwn(REFUSED, reason) ? REFUSED[reason]! : 'The sign-in was refused. Try again.';
