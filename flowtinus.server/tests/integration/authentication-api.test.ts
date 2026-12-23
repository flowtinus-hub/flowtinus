import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { API_SCOPES, insertApiToken, newApiToken } from '#features/api-tokens/api-tokens';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp, type AppOptions } from '../../api/app';
import { cookieOf, postSignIn } from '../helpers/signed-in';
import { insertMember, insertWorkspace, workspaceHandleOf } from '../helpers/workspaces';

setDefaultTimeout(60_000);

const EDITOR = 'https://flows.example.com';
const PASSWORD = 'correct horse battery';
const DAY = 24 * 60 * 60 * 1000;

describe('sign in with an email and a password', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let ana: string;
    let bia: string;
    let workspaceId: string;
    const now = () => new Date(clock);

    const make = (options: AppOptions = {}) => createApp(db, 'DEV', undefined, undefined, { editorUrl: `${EDITOR}/`, now, ...options });
    const signIn = (email: string, password = PASSWORD, options: { cookie?: string; ip?: string; forwarded?: string } = {}, to = app) =>
        postSignIn(
            to,
            { email, password },
            {
                origin: EDITOR,
                ...(options.cookie ? { cookie: options.cookie } : {}),
                ...(options.forwarded ? { 'x-forwarded-for': options.forwarded } : {}),
            },
            options.ip,
        );
    const get = (path: string, headers: Record<string, string> = {}, to = app) => to.request(path, { headers });
    const session = async (email = 'ana@example.com') => cookieOf(await signIn(email));

    beforeAll(async () => {
        db = await openDatabase('memory://');
    });
    afterAll(() => db.close());
    beforeEach(async () => {
        clock = Date.parse('2026-12-01T12:00:00Z');
        await db.query('DELETE FROM sign_in_attempts');
        workspaceId = crypto.randomUUID();
        await insertWorkspace(db, workspaceId);
        ana = await insertMember(db, workspaceId, { id: crypto.randomUUID(), name: 'Ana Silva' });
        bia = await insertMember(db, workspaceId, { id: crypto.randomUUID(), name: 'Bia', role: 'viewer' });
        await db.query("UPDATE users SET email = id::text || '@old.example.com' WHERE email IN ('ana@example.com', 'bia@example.com')");
        await db.exec('DELETE FROM user_emails e USING users u WHERE u.id = e.user_id AND u.email <> e.email');
        await db.query("UPDATE users SET email = 'ana@example.com' WHERE id = $1", [ana]);
        await db.query("UPDATE users SET email = 'bia@example.com' WHERE id = $1", [bia]);
        expect(await setPassword(db, ana, PASSWORD)).toMatchObject({ ok: true });
        expect(await setPassword(db, bia, PASSWORD)).toMatchObject({ ok: true });
        app = make();
    });

    test('opens a session in a cookie no script or other site gets, and the editor routes answer to it', async () => {
        const answer = await signIn(' ANA@example.com ');
        expect(answer.status).toBe(200);
        const cookie = answer.headers.get('set-cookie')!;
        for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
            expect(cookie).toContain(part);
        }
        const value = cookieOf(answer).split('=')[1]!;
        expect(value.length).toBeGreaterThanOrEqual(43);
        expect(await answer.text()).not.toContain(value);
        expect(JSON.stringify(await db.query('SELECT * FROM sessions'))).not.toContain(value);

        const me = await get('/me', { cookie: cookieOf(answer) });
        expect(await me.json()).toMatchObject({ id: ana, name: 'Ana Silva' });
    });

    test('without a session, or with one that is not ours, the editor routes answer 401', async () => {
        for (const headers of [{}, { cookie: '__Host-flowtinus=made-up' }, { 'x-user-id': ana }] as Record<string, string>[]) {
            const answer = await get('/me', headers);
            expect(answer.status).toBe(401);
            expect(await answer.json()).toMatchObject({ error: { code: 'unauthenticated' } });
        }
    });

    test('a wrong password, an unknown email and a user with no password get the same answer', async () => {
        const nobody = await insertMember(db, workspaceId, { id: crypto.randomUUID() });
        const answers = await Promise.all([
            signIn('ana@example.com', 'not her password'),
            signIn('nobody@example.com'),
            signIn(`${nobody}@example.com`),
            signIn('ana@example.com', 'x'.repeat(5000)),
        ]);
        const read = await Promise.all(
            answers.map(async a => ({ status: a.status, body: await a.text(), cookie: a.headers.get('set-cookie') })),
        );
        expect(read[0]).toMatchObject({ status: 401, cookie: null });
        for (const other of read) {
            expect(other).toEqual(read[0]!);
        }
    });

    test('a text no database takes is refused, not an error', async () => {
        expect((await signIn('ana\0@example.com')).status).toBe(400);
        expect((await signIn('ana@example.com', 'not her\0password')).status).toBe(400);
    });

    test('an unknown email takes as long as a wrong password', async () => {
        const time = async (email: string) => {
            const times: number[] = [];
            for (let i = 0; i < 7; i++) {
                await db.query('DELETE FROM sign_in_attempts');
                const t0 = performance.now();
                await signIn(email, 'not the password');
                times.push(performance.now() - t0);
            }
            return times.sort((a, b) => a - b)[3]!;
        };
        await time('ana@example.com');
        const [known, unknown] = [await time('ana@example.com'), await time('nobody@example.com')];
        expect(unknown).toBeGreaterThan(known * 0.5);
        expect(unknown).toBeLessThan(known * 2);
    });

    test('signing out ends the session on the server, not only in the browser', async () => {
        const cookie = await session();
        const out = await app.request('/auth/sign-out', { method: 'POST', headers: { cookie, origin: EDITOR } });
        expect(out.status).toBe(200);
        expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
        expect((await get('/me', { cookie })).status).toBe(401);
    });

    test('signing in again in the same browser ends the session it had', async () => {
        const first = await session();
        const second = cookieOf(await signIn('bia@example.com', PASSWORD, { cookie: first }));
        expect((await get('/me', { cookie: first })).status).toBe(401);
        expect(await (await get('/me', { cookie: second })).json()).toMatchObject({ id: bia });
    });

    describe('how long a session lasts', () => {
        const renew = (cookie: string) =>
            app.request('/auth/sessions/current/renew', { method: 'POST', headers: { cookie, origin: EDITOR } });

        test('7 days without use', async () => {
            const cookie = await session();
            clock += 6 * DAY;
            expect((await renew(cookie)).status).toBe(200);
            clock += 6 * DAY;
            expect((await get('/me', { cookie })).status).toBe(200);
            clock += DAY + 1;
            expect((await get('/me', { cookie })).status).toBe(401);
        });

        test('30 days at most, however much it is used', async () => {
            const cookie = await session();
            for (let day = 0; day < 29; day++) {
                clock += DAY;
                expect((await renew(cookie)).status).toBe(200);
            }
            clock += DAY;
            expect((await get('/me', { cookie })).status).toBe(401);
        });

        test('as configured', async () => {
            const short = make({ session: { idleDays: 1, maxDays: 2 } });
            const cookie = cookieOf(await signIn('ana@example.com', PASSWORD, {}, short));
            clock += DAY + 1;
            expect((await get('/me', { cookie }, short)).status).toBe(401);
        });
    });

    describe('who the page says it is', () => {
        const save = (cookie: string, as: string) =>
            app.request(`/w/${workspaceHandleOf(workspaceId)}/projects`, {
                method: 'POST',
                headers: { cookie, origin: EDITOR, 'x-signed-in-as': as, 'content-type': 'application/json' },
                body: JSON.stringify({ name: crypto.randomUUID() }),
            });

        test("a request of one user's page is refused once another signed in in that browser", async () => {
            const anas = await session();
            expect((await save(anas, ana)).status).toBe(201);
            const bias = cookieOf(await signIn('bia@example.com', PASSWORD, { cookie: anas }));
            const refused = await save(bias, ana);
            expect(refused.status).toBe(401);
            expect(await refused.json()).toMatchObject({ error: { code: 'another-user' } });
        });
    });

    describe('writes with the cookie', () => {
        const write = (headers: Record<string, string>, cookie: string) =>
            app.request('/tokens', {
                method: 'POST',
                headers: { cookie, 'content-type': 'application/json', ...headers },
                body: JSON.stringify({ name: 't', scopes: ['flows:read'] }),
            });

        test("are taken only from the editor's own origin", async () => {
            const cookie = await session();
            expect((await write({ origin: EDITOR }, cookie)).status).toBe(201);
            const others: Record<string, string>[] = [
                { origin: 'https://evil.example.com' },
                { origin: 'null' },
                { origin: 'http://flows.example.com' },
                {},
            ];
            for (const headers of others) {
                expect((await write(headers, cookie)).status).toBe(403);
            }
            expect((await get('/me', { cookie, origin: 'https://evil.example.com' })).status).toBe(200);
        });

        test('a page of another site cannot sign its visitor in or out', async () => {
            const cookie = await session();
            const evil = { origin: 'https://evil.example.com' };
            expect((await postSignIn(app, { email: 'ana@example.com', password: PASSWORD }, evil)).status).toBe(403);
            expect((await app.request('/auth/sign-out', { method: 'POST', headers: { ...evil, cookie } })).status).toBe(403);
            expect((await get('/me', { cookie })).status).toBe(200);
        });
    });

    test('a token opens the MCP and no editor route; a session opens the editor routes and not the MCP', async () => {
        const { token } = newApiToken();
        await insertApiToken(db, { userId: ana, name: 'agent', token, scopes: API_SCOPES });
        const cookie = await session();
        const mcp = (headers: Record<string, string>) =>
            app.request('/mcp', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } }),
            });
        const byToken = await mcp({ authorization: `Bearer ${token}`, origin: 'https://agent.example.com' });
        expect(byToken.status).toBe(200);
        expect(await byToken.text()).toContain(workspaceHandleOf(workspaceId));
        expect((await mcp({ cookie })).status).toBe(401);
        expect((await get('/me', { authorization: `Bearer ${token}` })).status).toBe(401);
    });

    describe('failed attempts', () => {
        const fail = async (times: number, email = 'ana@example.com', options = {}, to = app) => {
            const statuses: number[] = [];
            for (let i = 0; i < times; i++) {
                statuses.push((await signIn(email, 'not the password', options, to)).status);
            }
            return statuses;
        };

        test('after 5, a wait that grows up to 15 minutes, for an email no user has too', async () => {
            for (const email of ['ana@example.com', 'nobody@example.com']) {
                expect(await fail(5, email)).toEqual([401, 401, 401, 401, 401]);
                const waits: number[] = [];
                for (let i = 0; i < 7; i++) {
                    const refused = await signIn(email);
                    expect(refused.status).toBe(429);
                    const wait = Number(refused.headers.get('retry-after'));
                    waits.push(wait);
                    clock += wait * 1000;
                    expect(await fail(1, email)).toEqual([401]);
                }
                expect(waits).toEqual([60, 120, 240, 480, 900, 900, 900]);
            }
        });

        test('never lock: after the wait the right password enters, and the count starts again', async () => {
            await fail(5);
            clock += 60_000;
            expect((await signIn('ana@example.com')).status).toBe(200);
            expect(await fail(5)).toEqual([401, 401, 401, 401, 401]);
        });

        test('sent at once are counted one by one', async () => {
            const answers = await Promise.all(Array.from({ length: 12 }, () => signIn('ana@example.com', 'not the password')));
            expect(answers.filter(a => a.status === 401)).toHaveLength(5);
            expect(answers.filter(a => a.status === 429)).toHaveLength(7);
        });

        test('are limited per address too, whatever the email; signing in does not clear them for the others', async () => {
            const ip = '203.0.113.7';
            for (let i = 0; i < 30; i++) {
                expect((await signIn(`u${i}@example.com`, 'not the password', { ip })).status).toBe(401);
                if (i === 10) {
                    expect((await signIn('ana@example.com', PASSWORD, { ip })).status).toBe(200);
                }
            }
            expect((await signIn('ana@example.com', PASSWORD, { ip })).status).toBe(429);
            expect((await signIn('ana@example.com', PASSWORD, { ip: '203.0.113.8' })).status).toBe(200);
            clock += 15 * 60_000;
            expect((await signIn('ana@example.com', PASSWORD, { ip })).status).toBe(200);
        });

        test('are one count for every spelling the database takes as the same email', async () => {
            const [same] = await db.query<{ same: boolean }>("SELECT lower('bİa@example.com') = 'bia@example.com' AS same");
            await fail(5, 'bia@example.com');
            for (const email of ['BIA@example.com', ' bia@example.com ', ...(same!.same ? ['bİa@example.com'] : [])]) {
                expect((await signIn(email)).status, email).toBe(429);
            }
        });

        test('are one count for the whole /64 an IPv6 client has', async () => {
            for (let i = 0; i < 30; i++) {
                await signIn(`v${i}@example.com`, 'not the password', { ip: `2001:db8:0:1::${i.toString(16)}` });
            }
            expect((await signIn('ana@example.com', PASSWORD, { ip: '2001:db8:0:1:ffff::1' })).status).toBe(429);
            expect((await signIn('ana@example.com', PASSWORD, { ip: '2001:db8:0:2::1' })).status).toBe(200);
            expect((await signIn('ana@example.com', PASSWORD, { ip: '::1' })).status).toBe(200);
        });

        test('nothing the client writes before the last forwarded address counts, whatever form the proxy gives it', async () => {
            const behind = make({ trustedProxies: ['10.0.0.0/8'] });
            for (const [n, hop] of ['203.0.113.20:4711', 'unknown', '[2001:db8:0:9::1]:443'].entries()) {
                const from = (i: number) => ({ ip: `10.0.1.${n}`, forwarded: `198.51.100.${i}, ${hop}` });
                for (let i = 0; i < 30; i++) {
                    await signIn(`f${n}-${i}@example.com`, 'not the password', from(i), behind);
                }
                expect((await signIn('ana@example.com', PASSWORD, from(200), behind)).status, hop).toBe(429);
            }
        });

        test('no other header says an address, not even through a trusted proxy', async () => {
            const behind = make({ trustedProxies: ['10.0.0.2'] });
            const attempt = (i: number, password: string, email: string) =>
                postSignIn(
                    behind,
                    { email, password },
                    { origin: EDITOR, 'x-real-ip': `198.51.100.${i}`, forwarded: `for=198.51.100.${i}`, 'x-client-ip': `198.51.100.${i}` },
                    '10.0.0.2',
                );
            for (let i = 0; i < 30; i++) {
                await attempt(i, 'not the password', `r${i}@example.com`);
            }
            expect((await attempt(200, PASSWORD, 'ana@example.com')).status).toBe(429);
        });

        test('a forwarded address counts only when a trusted proxy says it', async () => {
            const behind = make({ trustedProxies: ['10.0.0.0/8'] });
            const from = (ip: string, forwarded: string) => signIn('ana@example.com', PASSWORD, { ip, forwarded }, behind);
            for (let i = 0; i < 30; i++) {
                await signIn(
                    `p${i}@example.com`,
                    'not the password',
                    { ip: '10.0.0.2', forwarded: `198.51.100.${i}, 203.0.113.9` },
                    behind,
                );
            }
            expect((await from('10.0.0.2', '203.0.113.9')).status).toBe(429);
            expect((await from('::ffff:10.0.0.3', '203.0.113.9, 10.1.1.1')).status).toBe(429);
            expect((await from('10.0.0.2', '203.0.113.10')).status).toBe(200);
            expect((await from('203.0.113.9', '203.0.113.10')).status).toBe(429);
        });
    });
});
