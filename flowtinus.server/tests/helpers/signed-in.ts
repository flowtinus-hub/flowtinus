import type { Database } from '#shared/database/database';
import { createApp } from '../../api/app';

const ORIGIN = 'http://localhost';
const PASSWORD = 'a password of the tests';

type App = ReturnType<typeof createApp>;

const post = (app: App, path: string, body: Record<string, string>, headers: Record<string, string>, address?: string) =>
    app.request(
        path,
        {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        },
        address ? { requestIP: () => ({ address, family: 'IPv4', port: 1 }) } : undefined,
    );

export const postSignIn = (
    app: App,
    credentials: { email: string; password: string },
    headers: Record<string, string> = {},
    address?: string,
) => post(app, '/auth/password', credentials, headers, address);

export const postSetup = (
    app: App,
    fields: { code: string; name: string; email: string; password: string },
    headers: Record<string, string> = {},
    address?: string,
) => post(app, '/auth/setup', fields, headers, address);

export const cookieOf = (answer: Response) => answer.headers.get('set-cookie')?.split(';')[0] ?? '';

let hash: Promise<string> | undefined;
const sessions = new WeakMap<Database, Map<string, Promise<string>>>();

async function signIn(db: Database, userId: string): Promise<string> {
    hash ??= Bun.password.hash(PASSWORD, { algorithm: 'argon2id', memoryCost: 8, timeCost: 1 });
    await db.query('INSERT INTO user_passwords (user_id, hash) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET hash = EXCLUDED.hash', [
        userId,
        await hash,
    ]);
    const [user] = await db.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
    const answer = await postSignIn(createApp(db, 'DEV'), { email: user!.email, password: PASSWORD });
    if (answer.status !== 200) {
        throw new Error(`${userId} could not sign in: ${answer.status} ${await answer.text()}`);
    }
    return cookieOf(answer);
}

export async function signedIn(db: Database, userId: string, origin = ORIGIN): Promise<{ cookie: string; origin: string }> {
    const known = sessions.get(db) ?? new Map<string, Promise<string>>();
    sessions.set(db, known);
    const session = known.get(userId) ?? signIn(db, userId);
    known.set(userId, session);
    return { cookie: await session, origin };
}
