import { z } from 'zod';

/** a count of saves; on a local server, the hash of the file's text as read */
export type Revision = number | string;

export const REVISION = z.union([z.number().int().min(0), z.string()]);

export const savesCounted = (revision: Revision): number | null => (typeof revision === 'number' ? revision : null);

export const fileHash = (revision: Revision): string | null => (typeof revision === 'string' ? revision : null);
