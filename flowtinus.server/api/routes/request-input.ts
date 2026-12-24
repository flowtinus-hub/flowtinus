import type { Context } from 'hono';
import { z } from 'zod';
import { plainText } from '#shared/use-cases/validate';

export const Id = z.object({ id: z.uuid('Invalid') });

export const Password = z.object({ password: plainText().min(1, 'Required') });

export const jsonBody = (c: Context) => c.req.json<unknown>().catch(() => undefined);

export async function bodyWith(c: Context, fields: Record<string, string>): Promise<unknown> {
    const body = await jsonBody(c);
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body, ...fields } : body;
}

/** null: larger than `max`, and not read any further */
export async function bytesUpTo(c: Context, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
    if (Number(c.req.header('content-length')) > max) {
        return null;
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of c.req.raw.body ?? []) {
        size += chunk.length;
        if (size > max) {
            return null;
        }
        chunks.push(chunk);
    }
    return new Uint8Array(Buffer.concat(chunks));
}
