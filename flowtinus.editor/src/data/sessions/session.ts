import type { SignInProvider } from './sign-in-methods';

export type UserSession = {
    id: string;
    current: boolean;
    method: string;
    userAgent: string | null;
    createdAt: Date;
    lastUsedAt: Date;
};

export const methodName = (method: string, providers: SignInProvider[]) =>
    method === 'password' ? 'Password' : (providers.find(({ id }) => id === method)?.name ?? method);
