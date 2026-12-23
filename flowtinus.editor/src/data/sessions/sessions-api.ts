import { api, type ApiResult } from '@/lib/api';
import type { UserSession } from './session';

type SessionDto = Omit<UserSession, 'createdAt' | 'lastUsedAt'> & { createdAt: string; lastUsedAt: string };

export async function listSessions(): Promise<ApiResult<UserSession[]>> {
    const result = await api<{ items: SessionDto[] }>('/auth/sessions');
    if (!result.ok) {
        return result;
    }
    const items = result.value.items.map(dto => ({
        ...dto,
        createdAt: new Date(dto.createdAt),
        lastUsedAt: new Date(dto.lastUsedAt),
    }));
    return { ok: true, value: items };
}

export async function endSession(id: string): Promise<ApiResult<{ ended: number }>> {
    const result = await api<{ ended: number }>(`/auth/sessions/${id}`, { method: 'DELETE' });
    // over by itself since the list was read: what was asked for
    return !result.ok && result.error.code === 'not-found' ? { ok: true, value: { ended: 0 } } : result;
}

export const endOtherSessions = () => api<{ ended: number }>('/auth/sessions/end-others', { method: 'POST' });

export const changePassword = (password: string) => api('/auth/password', { method: 'PUT', body: { password } });
