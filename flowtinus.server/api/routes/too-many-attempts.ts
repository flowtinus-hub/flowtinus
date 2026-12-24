import type { Context } from 'hono';

export function tooManyAttempts(c: Context, waitSeconds: number) {
    c.header('Retry-After', String(waitSeconds));
    const minutes = Math.ceil(waitSeconds / 60);
    const message = `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
    return c.json({ error: { code: 'too-many-attempts', message } }, 429);
}
