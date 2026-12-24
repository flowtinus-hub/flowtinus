import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { postSignIn } from '../helpers/signed-in';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(90_000);

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

describe.skipIf(!container)('sign-ins at once, on Postgres (each on its own connection)', () => {
    let db: Database;

    beforeAll(async () => {
        db = await openDatabase(container!.getConnectionUri());
    });
    afterAll(async () => {
        await db?.close();
        await container?.stop();
    });

    const attempts = (email: string, address: string) => {
        const app = createApp(db, 'DEV');
        return async (password: string) => (await postSignIn(app, { email, password }, {}, address)).status;
    };
    const count = (statuses: number[], status: number) => statuses.filter(s => s === status).length;

    test('no more than the free attempts get to guess a password', async () => {
        const id = await insertUser(db);
        await setPassword(db, id, 'correct horse battery');
        const signIn = attempts(`${id}@example.com`, '203.0.113.1');
        const statuses = await Promise.all(Array.from({ length: 12 }, () => signIn('not this password')));
        expect([count(statuses, 401), count(statuses, 429)]).toEqual([5, 7]);
    });

    test('nor by spelling the email in another way the database takes as the same', async () => {
        const id = await insertUser(db);
        await db.query("UPDATE users SET email = 'editor@example.com' WHERE id = $1", [id]);
        await setPassword(db, id, 'correct horse battery');
        const spellings = ['editor', 'edİtor', 'EDITOR', 'edItor', 'Editor', 'EdİTOR'].map(name => `${name}@example.com`);
        const statuses: number[] = [];
        for (const email of spellings) {
            statuses.push(await attempts(email, '203.0.113.3')('not this password'));
        }
        expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    });

    test('an address gets no more guesses by trying many emails', async () => {
        const statuses = await Promise.all(
            Array.from({ length: 40 }, (_, i) => attempts(`nobody${i}@example.com`, '203.0.113.2')('not this password')),
        );
        expect([count(statuses, 401), count(statuses, 429)]).toEqual([30, 10]);
    });
});
