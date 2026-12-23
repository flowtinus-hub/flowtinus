import { api } from '@/lib/api';

export const rename = (name: string) => api<{ name: string }>('/profile', { method: 'PATCH', body: { name } });

export const setPhoto = (photo: Blob) => api<{ photoVersion: string }>('/profile/photo', { method: 'PUT', body: photo });

export const removePhoto = () => api<{ photoVersion: null }>('/profile/photo', { method: 'DELETE' });

/** the version makes a page already open load the new photo */
export const photoUrl = (userId: string, version: string) => `/api/profile/photos/${userId}?v=${version}`;
