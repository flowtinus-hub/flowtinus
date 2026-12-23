import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { cookieOf, postSignIn } from '../helpers/signed-in';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(90_000);

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

describe.skipIf(!container)('password changes at once, on Postgres (each on its own connection)', () => {
    let db: Database;

    beforeAll(async () => {
        db = await openDatabase(container!.getConnectionUri());
    });
    afterAll(async () => {
        await db?.close();
        await container?.stop();
    });

    const OLD = 'correct horse battery';
    const NEW = 'another horse battery';

    const person = async () => {
        const id = await insertUser(db);
        await setPassword(db, id, OLD);
        const app = createApp(db, 'DEV');
        const send = (cookie: string, method: string, path: string, password?: string) =>
            app.request(path, {
                method,
                headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
                body: password === undefined ? undefined : JSON.stringify({ password }),
            });
        const signIn = (password: string) => postSignIn(app, { email: `${id}@example.com`, password });
        return { id, send, signIn, session: async () => cookieOf(await signIn(OLD)) };
    };

    const waiting = async () =>
        (await db.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).length;
    const until = async (what: () => Promise<boolean>) => {
        for (const end = Date.now() + 20_000; !(await what()); await Bun.sleep(20)) {
            expect(Date.now()).toBeLessThan(end);
        }
    };

    /** the change stops after writing the new hash, before its commit, while `late` proves the old password */
    const duringTheChange = async (who: Awaited<ReturnType<typeof person>>, cookie: string, late: () => Response | Promise<Response>) => {
        await who.session();
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const { promise: held, resolve: hold } = Promise.withResolvers<void>();
        const holding = db.transaction(async tx => {
            await tx.query('SELECT 1 FROM sessions WHERE user_id = $1 FOR UPDATE', [who.id]);
            hold();
            await released;
        });
        await held;
        const change = who.send(cookie, 'PUT', '/auth/password', NEW);
        await until(async () => (await waiting()) === 1);
        let settled = false;
        const answer = Promise.resolve(late()).finally(() => (settled = true));
        await until(async () => settled || (await waiting()) === 2);
        release();
        await holding;
        expect((await change).status).toBe(200);
        return answer;
    };

    test('a sign-in that proved the old password opens no session once the change is made', async () => {
        const who = await person();
        const cookie = await who.session();
        const answer = await duringTheChange(who, cookie, () => who.signIn(OLD));
        expect(answer.status).toBe(401);
        expect(await answer.json()).toMatchObject({ error: { message: 'Wrong email or password.' } });
        expect(answer.headers.get('set-cookie')).toBeNull();
        expect(((await (await who.send(cookie, 'GET', '/auth/sessions')).json()) as any).items).toHaveLength(1);
        expect((await who.signIn(NEW)).status).toBe(200);
    });

    test('nor does it count as a reauthentication', async () => {
        const who = await person();
        const cookie = await who.session();
        const answer = await duringTheChange(who, cookie, () => who.send(cookie, 'POST', '/auth/reauthenticate', OLD));
        expect(answer.status).toBe(403);
        expect(await answer.json()).toMatchObject({ error: { code: 'wrong-password' } });
    });

    test('from several sessions of a user, one wins and the others are over', async () => {
        const who = await person();
        const cookies: string[] = [];
        for (let i = 0; i < 5; i++) {
            cookies.push(await who.session());
        }
        const statuses = await Promise.all(
            cookies.map(async (cookie, i) => (await who.send(cookie, 'PUT', '/auth/password', `${NEW} ${i}`)).status),
        );
        expect(statuses.toSorted()).toEqual([200, 401, 401, 401, 401]);
        expect((await who.signIn(`${NEW} ${statuses.indexOf(200)}`)).status).toBe(200);
        const alive = await Promise.all(cookies.map(async cookie => (await who.send(cookie, 'GET', '/me')).status));
        expect(alive).toEqual(statuses);
    });
});
