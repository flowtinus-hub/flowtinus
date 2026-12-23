import type { UserStatus } from '@/data/users/user';
import { api, type ApiResult } from '@/lib/api';

export type EmergencyUser = { name: string; email: string; status: UserStatus; isAdmin: boolean };

/** `secondsLeft`: when it was read, by the server's clock */
export type EmergencySession = { user: EmergencyUser; expiresAt: Date; secondsLeft: number };

const SESSION = '/auth/emergency/session';

export const readEmergencyLink = (token: string) => api<EmergencyUser>('/auth/emergency/read', { method: 'POST', body: { token } });

export const openEmergencySession = (token: string) => api('/auth/emergency', { method: 'POST', body: { token } });

export async function getEmergencySession(): Promise<ApiResult<EmergencySession>> {
    const result = await api<Omit<EmergencySession, 'expiresAt'> & { expiresAt: string }>(SESSION);
    return result.ok ? { ok: true, value: { ...result.value, expiresAt: new Date(result.value.expiresAt) } } : result;
}

export const endEmergencySession = () => api(SESSION, { method: 'DELETE' });

export const recoverWithPassword = (password: string) => api(`${SESSION}/password`, { method: 'POST', body: { password } });

/** the address of the provider to go to */
export const recoverWithProvider = (provider: string) => api<{ url: string }>(`${SESSION}/oidc/${provider}/start`, { method: 'POST' });

export const nameServerAdmin = () => api(`${SESSION}/server-admin`, { method: 'POST' });
