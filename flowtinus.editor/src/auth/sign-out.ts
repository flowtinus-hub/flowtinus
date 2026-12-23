import { api, type ApiResult } from '@/lib/api';
import { leaveSignedOut } from './session';

export async function signOut(): Promise<ApiResult<unknown>> {
    const result = await api('/auth/sign-out', { method: 'POST' });
    if (result.ok) {
        leaveSignedOut();
    }
    return result;
}
