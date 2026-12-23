import { api } from '@/lib/api';

export const getSetup = () => api<{ open: boolean }>('/auth/setup');

export type FirstServerAdmin = { code: string; name: string; email: string; password: string };

export const setUpServer = (admin: FirstServerAdmin) => api<{ userId: string }>('/auth/setup', { method: 'POST', body: admin });
