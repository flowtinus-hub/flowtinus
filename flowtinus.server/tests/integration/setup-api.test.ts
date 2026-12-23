import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { makeSetupCode } from '#features/authentication/setup';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { cookieOf, postSetup, postSignIn, signedIn } from '../helpers/signed-in';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const HOUR = 60 * 60 * 1000;
const ROOT = { name: 'Root', email: 'root@example.com', password: 'correct horse battery' };

describe('the first server admin, on a server that never had one', () => {
    let template: Database;
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let clock: number;

    beforeAll(async () => {
        template = await openDatabase('memory://');
    });
    afterAll(() => template.close());
    beforeEach(async () => {
        db = template;
        await db.exec(
            'TRUNCATE users CASCADE; TRUNCATE sign_in_attempts; UPDATE server_setup SET done_at = NULL, code_hash = NULL, code_expires_at = NULL',
        );
        clock = Date.now();
        app = createApp(db, 'DEV', undefined, undefined, { now: () => new Date(clock) });
    });

    const code = async () => (await makeSetupCode(db, new Date(clock)))!;
    const setup = (fields: Record<string, string>, address?: string) => postSetup(app, { code: '', ...ROOT, ...fields }, {}, address);
    const isOpen = async () => ((await (await app.request('/auth/setup')).json()) as { open: boolean }).open;
    const audit = async (cookie: string) =>
        ((await (await app.request('/admin/audit', { headers: { cookie } })).json()) as { items: Record<string, any>[] }).items;

    test('is made with the code and a password, signed in, and signs in again with that password', async () => {
        expect(await isOpen()).toBe(true);
        const answer = await setup({ code: await code(), email: ' Root@example.com ' });
        expect(answer.status).toBe(201);
        const me = await app.request('/me', { headers: { cookie: cookieOf(answer) } });
        expect(await me.json()).toMatchObject({ name: 'Root', email: 'Root@example.com', isAdmin: true, workspaces: [] });
        expect(await isOpen()).toBe(false);
        expect((await postSignIn(app, ROOT)).status).toBe(200);
    });

    test('takes the code however it was typed', async () => {
        expect((await setup({ code: ` ${(await code()).toLowerCase().replaceAll('-', ' ')} ` })).status).toBe(201);
    });

    test('is refused with no code, a wrong one, one voided by a newer one or one older than an hour', async () => {
        const refused = async (value: string) => {
            const answer = await setup({ code: value });
            expect(answer.headers.get('set-cookie')).toBeNull();
            return answer.status;
        };
        expect(await refused('')).toBe(400);
        expect(await refused('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA')).toBe(403);
        const first = await code();
        const second = await code();
        expect(await refused(first)).toBe(403);
        clock += HOUR;
        expect(await refused(second)).toBe(403);
        clock -= 1;
        expect((await setup({ code: second })).status).toBe(201);
    });

    test('what is refused for another reason does not use up the code', async () => {
        const value = await code();
        await insertUser(db);
        await db.query("UPDATE users SET email = 'taken@example.com'");
        const refusals: [Record<string, string>, number, string][] = [
            [{ password: 'too short' }, 400, 'password'],
            [{ email: 'no email' }, 400, 'email'],
            [{ name: ' ' }, 400, 'name'],
            [{ name: 'Ro\0ot' }, 400, 'name'],
            [{ email: 'ro\0ot@example.com' }, 400, 'email'],
            [{ password: 'correct horse\0battery' }, 400, 'password'],
            [{ code: `${value}\0` }, 400, 'code'],
            [{ email: 'TAKEN@example.com' }, 409, 'email'],
        ];
        for (const [fields, status, field] of refusals) {
            const answer = await setup({ code: value, ...fields });
            expect(answer.status, field).toBe(status);
            expect(((await answer.json()) as any).error.fields, field).toHaveProperty(field);
        }
        const made = await setup({ code: value });
        expect(made.status).toBe(201);
        const failures = (await audit(cookieOf(made))).filter(e => e.result === 'failure');
        expect(failures).toMatchObject([
            { action: 'setup', actor: { kind: 'unknown' }, target: null, details: { refused: 'email' } },
            { action: 'setup', actor: { kind: 'unknown' }, target: null, details: { refused: 'password' } },
        ]);
        expect(JSON.stringify(failures)).not.toMatch(/taken@example|too short/i);
    });

    test('is made once: no code is made or taken after, even when that server admin is one no more', async () => {
        const value = await code();
        expect((await setup({ code: value })).status).toBe(201);
        expect((await setup({ code: value, email: 'other@example.com' })).status).toBe(409);
        await db.query('UPDATE users SET is_admin = false');
        expect(await makeSetupCode(db, new Date(clock))).toBeNull();
        expect(await isOpen()).toBe(false);
    });

    test('voids the code of a server that got its server admin another way', async () => {
        const value = await code();
        await insertUser(db, 'Seeded', true);
        expect((await setup({ code: value })).status).toBe(409);
        expect(await makeSetupCode(db, new Date(clock))).toBeNull();
    });

    test('an address gets only so many guesses', async () => {
        const statuses: number[] = [];
        for (let i = 0; i < 31; i++) {
            statuses.push((await setup({ code: 'AAAA' }, '203.0.113.9')).status);
        }
        expect(statuses.filter(s => s === 403)).toHaveLength(30);
        expect(statuses.at(-1)).toBe(429);
        const made = await setup({ code: await code() }, '203.0.113.10');
        expect(made.status).toBe(201);
        const waits = (await audit(cookieOf(made))).filter(e => e.action === 'sign-in-wait');
        expect(waits).toMatchObject([{ target: null, details: { counted: 'address' }, address: '203.0.113.9' }]);
    });

    test('is on the record, code and password left out', async () => {
        const wrong = 'WRNG-WRNG';
        await setup({ code: wrong });
        const value = await code();
        const answer = await setup({ code: value });
        const events = await audit(cookieOf(answer));
        const root = { email: ROOT.email };
        expect(events).toMatchObject([
            { action: 'sign-in', actor: root },
            { action: 'setup', result: 'success', actor: root, target: root },
            { action: 'setup-code-created', result: 'success', actor: { kind: 'command' }, address: null, browser: null },
            { action: 'setup', result: 'failure', actor: { kind: 'unknown' }, target: null, details: { refused: 'code' } },
        ]);
        const kept = JSON.stringify([events, await db.query('SELECT * FROM server_setup')]);
        for (const secret of [value, value.replaceAll('-', ''), wrong, ROOT.password]) {
            expect(kept).not.toContain(secret);
        }
    });

    test('a page of another site cannot set the server up', async () => {
        const answer = await postSetup(app, { ...ROOT, code: await code() }, { origin: 'https://evil.example.com' });
        expect(answer.status).toBe(403);
        expect(await isOpen()).toBe(true);
    });

    test('someone who is no server admin does not count as one', async () => {
        const id = await insertUser(db);
        await signedIn(db, id);
        expect(await isOpen()).toBe(true);
    });
});
