import { api } from '@/lib/api';

export type LinkKind = 'invitation' | 'recovery';

export const readLink = (kind: LinkKind, token: string) =>
    api<{ name: string; email: string }>(`/auth/${kind}/read`, { method: 'POST', body: { token } });

export const confirmLink = (kind: LinkKind, token: string, password: string) =>
    api<{ userId: string }>(`/auth/${kind}`, { method: 'POST', body: { token, password } });
