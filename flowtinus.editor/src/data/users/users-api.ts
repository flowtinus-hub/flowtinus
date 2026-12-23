import type { WorkspaceRole } from '@/data/workspaces/workspace';
import { api, type ApiResult } from '@/lib/api';
import type { NewLink, ProviderEmail, ServerUser, UserFilter, UserPage, UserStatus } from './user';

type UserDto = Omit<ServerUser, 'invitationExpiresAt'> & { invitationExpiresAt: string | null };

export async function listUsers({ search, status, page }: UserFilter): Promise<ApiResult<UserPage>> {
    const query = new URLSearchParams({ page: String(page), ...(search && { search }), ...(status && { status }) });
    const result = await api<Omit<UserPage, 'items'> & { items: UserDto[] }>(`/admin/users?${query}`);
    if (!result.ok) {
        return result;
    }
    const items = result.value.items.map(({ invitationExpiresAt: at, ...user }) => ({
        ...user,
        invitationExpiresAt: at ? new Date(at) : null,
    }));
    return { ok: true, value: { ...result.value, items } };
}

const post = <T>(path: string, body?: unknown) => api<T>(`/admin/users${path}`, { method: 'POST', body });

export const inviteUser = (person: { name: string; email: string }) => post<{ id: string; link: NewLink }>('', person);

export const resendInvitation = (id: string) => post<{ link: NewLink }>(`/${id}/invitation`);

export const cancelInvitation = (id: string) => api<unknown>(`/admin/users/${id}/invitation`, { method: 'DELETE' });

/** of an invited user, with a new link in place of the one it voids */
export const changeEmail = (id: string, email: string) =>
    api<{ link: NewLink | null }>(`/admin/users/${id}/email`, { method: 'PUT', body: { email } });

export const setProviderEmail = (id: string, there: ProviderEmail) =>
    api<{ link: NewLink }>(`/admin/users/${id}/invitation/provider-email`, { method: 'PUT', body: there });

export const makeRecoveryLink = (id: string) => post<{ link: NewLink }>(`/${id}/recovery`);

export type LeftWorkspaces = { withoutAdmin: { handle: string; name: string }[] };

export const previewDeactivation = (id: string) => api<LeftWorkspaces>(`/admin/users/${id}/deactivation`);

export const deactivateUser = (id: string) => post<LeftWorkspaces>(`/${id}/deactivate`);

export const reactivateUser = (id: string) => post<{ status: UserStatus }>(`/${id}/reactivate`);

export const setServerAdmin = (id: string, isAdmin: boolean) =>
    api<{ isAdmin: boolean }>(`/admin/users/${id}/server-admin`, { method: 'PUT', body: { isAdmin } });

export type ServerWorkspace = {
    id: string;
    handle: string;
    name: string;
    archived: boolean;
    members: { userId: string; name: string; email: string; role: WorkspaceRole; status: UserStatus }[];
};

export const listServerWorkspaces = () => api<{ items: ServerWorkspace[] }>('/admin/workspaces');

export const enterWorkspace = (id: string) => api<{ handle: string }>(`/admin/workspaces/${id}/enter`, { method: 'POST' });

export type LinkKind = 'invitation' | 'recovery';

export const readLink = (kind: LinkKind, token: string) =>
    api<{ name: string; email: string }>(`/auth/${kind}/read`, { method: 'POST', body: { token } });

export const confirmLink = (kind: LinkKind, token: string, password: string) =>
    api<{ userId: string }>(`/auth/${kind}`, { method: 'POST', body: { token, password } });
