import type { UserStatus } from '@/data/users/user';
import { api } from '@/lib/api';
import type { WorkspaceRole } from './workspace';

export type ServerWorkspace = {
    id: string;
    handle: string;
    name: string;
    archived: boolean;
    members: { userId: string; name: string; email: string; role: WorkspaceRole; status: UserStatus }[];
};

export const listServerWorkspaces = () => api<{ items: ServerWorkspace[] }>('/admin/workspaces');

export const enterWorkspace = (id: string) => api<{ handle: string }>(`/admin/workspaces/${id}/enter`, { method: 'POST' });
