import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { setPassword } from '#features/authentication/password';
import { workspaceRunEvents } from '#features/runs/run-events';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { STREAM_CHECK_MS } from '../../api/stream-access';
import { cookieOf, postSignIn } from '../helpers/signed-in';
import { insertMember, insertWorkspace, workspaceHandleOf } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const EDITOR = 'https://flows.example.com';
const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'another horse, another battery';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TOKEN = { name: 'agent', scopes: ['flows:read'] };

type SessionItem = { id: string; current: boolean; userAgent: string | null; lastUsedAt: string };

describe('live sessions and reauthentication', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let ana: string;
    let bia: string;
    let workspaceId: string;

    const signIn = async (email = 'ana@example.com', password = PASSWORD, userAgent = 'Tests') => {
        const answer = await postSignIn(app, { email, password }, { origin: EDITOR, 'user-agent': userAgent });
        return { status: answer.status, cookie: cookieOf(answer) };
    };
    const session = async (email?: string) => (await signIn(email)).cookie;
    const call = async (cookie: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
        const answer = await app.request(path, {
            method,
            headers: { cookie, origin: EDITOR, 'content-type': 'application/json', ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: answer.status, headers: answer.headers, body: (await answer.json()) as any };
    };
    const alive = async (cookie: string) => (await call(cookie, 'GET', '/me')).status === 200;
    const renew = (cookie: string) => call(cookie, 'POST', '/auth/sessions/current/renew');
    const sessionsOf = async (cookie: string): Promise<SessionItem[]> => (await call(cookie, 'GET', '/auth/sessions')).body.items;
    const reauthenticate = (cookie: string, password = PASSWORD, headers = {}) =>
        call(cookie, 'POST', '/auth/reauthenticate', { password }, headers);
    const changePassword = (cookie: string, password = NEW_PASSWORD, headers = {}) =>
        call(cookie, 'PUT', '/auth/password', { password }, headers);

    beforeAll(async () => {
        db = await openDatabase('memory://');
    });
    afterAll(() => db.close());
    beforeEach(async () => {
        clock = Date.parse('2026-12-01T12:00:00Z');
        await db.query('DELETE FROM sign_in_attempts');
        await db.query("UPDATE users SET email = id::text || '@old.example.com'");
        await db.exec('DELETE FROM user_emails e USING users u WHERE u.id = e.user_id AND u.email <> e.email');
        workspaceId = crypto.randomUUID();
        await insertWorkspace(db, workspaceId);
        ana = await insertMember(db, workspaceId, { id: crypto.randomUUID(), name: 'Ana Silva' });
        bia = await insertMember(db, workspaceId, { id: crypto.randomUUID(), name: 'Bia' });
        for (const [id, email] of [
            [ana, 'ana@example.com'],
            [bia, 'bia@example.com'],
        ]) {
            await db.query('UPDATE users SET email = $2 WHERE id = $1', [id, email]);
            expect(await setPassword(db, id!, PASSWORD)).toMatchObject({ ok: true });
        }
        app = createApp(db, 'DEV', undefined, undefined, {
            editorUrl: EDITOR,
            now: () => new Date(clock),
            streamCheckMs: 40,
        });
    });

    describe('what renews a session', () => {
        test('an idle page sees its session end without keeping it alive', async () => {
            const cookie = await session();
            const check = () => call(cookie, 'GET', '/auth/sessions/current');
            clock += 6 * DAY;
            const answer = await check();
            expect(answer.status).toBe(200);
            expect(answer.headers.get('cache-control')).toContain('no-store');
            clock += DAY;
            expect((await check()).status).toBe(401);
        });

        test('no request the editor makes by itself: polling, a stream reconnecting, an autosave', async () => {
            const cookie = await session();
            const project = `/w/${workspaceHandleOf(workspaceId)}/projects`;
            for (let day = 0; day < 6; day++) {
                clock += DAY;
                expect(await alive(cookie)).toBe(true);
                expect((await call(cookie, 'GET', '/runs')).status).toBe(200);
                expect((await call(cookie, 'POST', project, { name: `p${day}` })).status).toBe(201);
                const stream = await app.request('/runs/events', { headers: { cookie } });
                expect(stream.status).toBe(200);
                await stream.body!.cancel();
            }
            clock += DAY + 1;
            expect(await alive(cookie)).toBe(false);
        });

        test('the person at the page does, up to the 30 days', async () => {
            const cookie = await session();
            for (let day = 0; day < 29; day++) {
                clock += DAY;
                expect((await renew(cookie)).status).toBe(200);
            }
            clock += DAY - 1;
            expect(await alive(cookie)).toBe(true);
            clock += 1;
            expect((await renew(cookie)).status).toBe(401);
        });
    });

    describe('the sessions of a user', () => {
        test('are listed with their browser, the current one said, and nothing that opens one', async () => {
            const first = (await signIn('ana@example.com', PASSWORD, 'Firefox')).cookie;
            clock += MINUTE;
            const second = (await signIn('ana@example.com', PASSWORD, 'Chrome')).cookie;
            await session('bia@example.com');
            const { body } = await call(second, 'GET', '/auth/sessions');
            expect(body.items).toEqual([
                {
                    id: expect.any(String),
                    current: true,
                    method: 'password',
                    userAgent: 'Chrome',
                    createdAt: '2026-12-01T12:01:00.000Z',
                    lastUsedAt: '2026-12-01T12:01:00.000Z',
                },
                expect.objectContaining({ current: false, userAgent: 'Firefox' }),
            ]);
            const [row] = await db.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE user_id = $1 LIMIT 1', [ana]);
            expect(JSON.stringify(body)).not.toContain(row!.token_hash);
            expect(await alive(first)).toBe(true);
        });

        test('leave out those already over', async () => {
            await session();
            clock += 7 * DAY;
            expect(await sessionsOf(await session())).toHaveLength(1);
        });

        test('one is ended, by its own user only', async () => {
            const [mine, other, bias] = [await session(), await session(), await session('bia@example.com')];
            const { id } = (await sessionsOf(mine)).find(s => !s.current)!;
            expect((await call(bias, 'DELETE', `/auth/sessions/${id}`)).status).toBe(404);
            expect(await alive(other)).toBe(true);
            expect((await call(mine, 'DELETE', `/auth/sessions/${id}`)).status).toBe(200);
            expect(await alive(other)).toBe(false);
            expect(await alive(mine)).toBe(true);
            expect((await call(mine, 'DELETE', '/auth/sessions/not-an-id')).status).toBe(400);
        });

        test('all the others are ended', async () => {
            const [mine, second, third, bias] = [await session(), await session(), await session(), await session('bia@example.com')];
            expect((await call(mine, 'POST', '/auth/sessions/end-others')).body).toEqual({ ended: 2 });
            expect(await Promise.all([mine, second, third, bias].map(alive))).toEqual([true, false, false, true]);
        });

        test('nobody reaches them without a session', async () => {
            for (const [method, path] of [
                ['GET', '/auth/sessions'],
                ['GET', '/auth/sessions/current'],
                ['POST', '/auth/sessions/end-others'],
                ['POST', '/auth/sessions/current/renew'],
                ['POST', '/auth/reauthenticate'],
                ['PUT', '/auth/password'],
            ] as const) {
                expect((await call('', method, path)).status, path).toBe(401);
            }
        });
    });

    describe('a recent authentication', () => {
        test('is required to make a token and to change the password, whatever the use of the session', async () => {
            const cookie = await session();
            clock += 10 * MINUTE;
            expect((await call(cookie, 'POST', '/tokens', TOKEN)).status).toBe(201);
            clock += 1;
            await renew(cookie);
            for (const refused of [await call(cookie, 'POST', '/tokens', TOKEN), await changePassword(cookie)]) {
                expect(refused.status).toBe(403);
                expect(refused.body.error.code).toBe('reauthentication-required');
            }
            expect((await call(cookie, 'GET', '/tokens')).body.items).toHaveLength(1);
            expect((await signIn()).status).toBe(200);

            expect((await reauthenticate(cookie)).status).toBe(200);
            expect((await call(cookie, 'POST', '/tokens', TOKEN)).status).toBe(201);
            clock += 10 * MINUTE + 1;
            expect((await call(cookie, 'POST', '/tokens', TOKEN)).status).toBe(403);
        });

        test('renews no other session, and does not move the 30 days', async () => {
            const [cookie, other] = [await session(), await session()];
            for (let day = 0; day < 29; day++) {
                clock += DAY;
                expect((await reauthenticate(cookie)).status).toBe(200);
            }
            expect((await call(other, 'POST', '/tokens', TOKEN)).status).toBe(401);
            clock += DAY;
            expect(await alive(cookie)).toBe(false);
        });

        test('a wrong password is no ended session, and lets nothing through', async () => {
            const cookie = await session();
            clock += 11 * MINUTE;
            const wrong = await reauthenticate(cookie, 'not her password');
            expect(wrong.status).toBe(403);
            expect(wrong.body.error.code).toBe('wrong-password');
            expect((await call(cookie, 'POST', '/tokens', TOKEN)).status).toBe(403);
            expect(await alive(cookie)).toBe(true);
        });

        test("another user's password proves nothing", async () => {
            await setPassword(db, bia, NEW_PASSWORD);
            const cookie = await session();
            clock += 11 * MINUTE;
            const answer = await call(cookie, 'POST', '/auth/reauthenticate', { email: 'bia@example.com', password: NEW_PASSWORD });
            expect(answer.status).toBe(403);
            expect((await call(cookie, 'POST', '/tokens', TOKEN)).status).toBe(403);
        });

        test('has one count of failed attempts with the sign-in', async () => {
            const cookie = await session();
            for (let i = 0; i < 3; i++) {
                expect((await reauthenticate(cookie, 'not her password')).status).toBe(403);
            }
            for (let i = 0; i < 2; i++) {
                expect((await signIn('ana@example.com', 'not her password')).status).toBe(401);
            }
            const refused = await reauthenticate(cookie);
            expect(refused.status).toBe(429);
            expect(refused.headers.get('retry-after')).toBe('60');
            clock += MINUTE;
            expect((await reauthenticate(cookie)).status).toBe(200);
            expect((await signIn()).status).toBe(200);
        });

        test("is taken only from the editor's own origin, and from a page of the same user", async () => {
            const cookie = await session();
            const evil = { origin: 'https://evil.example.com' };
            expect((await reauthenticate(cookie, PASSWORD, evil)).status).toBe(403);
            expect((await changePassword(cookie, NEW_PASSWORD, evil)).status).toBe(403);
            expect((await reauthenticate(cookie, PASSWORD, { 'x-signed-in-as': bia })).body.error.code).toBe('another-user');
        });
    });

    describe('changing the password', () => {
        test('ends the other sessions, and only the new one signs in', async () => {
            const [mine, other, bias] = [await session(), await session(), await session('bia@example.com')];
            expect((await changePassword(mine)).status).toBe(200);
            expect(await Promise.all([mine, other, bias].map(alive))).toEqual([true, false, true]);
            expect((await signIn()).status).toBe(401);
            expect((await signIn('ana@example.com', NEW_PASSWORD)).status).toBe(200);
        });

        test('one the rules refuse changes nothing and ends no session', async () => {
            const [mine, other] = [await session(), await session()];
            for (const password of ['too short', 'x'.repeat(129), '123456789123456789', 'a NUL \0 in the middle']) {
                const refused = await changePassword(mine, password);
                expect(refused.status, password).toBe(400);
                expect(refused.body.error.fields.password).toBeString();
            }
            expect(await alive(other)).toBe(true);
            expect((await signIn()).status).toBe(200);
        });

        test('from two sessions at once, one wins and the other is over', async () => {
            const cookies = [await session(), await session()];
            const answers = await Promise.all(cookies.map((cookie, i) => changePassword(cookie, `${NEW_PASSWORD} ${i}`)));
            expect(answers.map(a => a.status).sort()).toEqual([200, 401]);
            const winner = answers.findIndex(a => a.status === 200);
            expect((await signIn('ana@example.com', `${NEW_PASSWORD} ${winner}`)).status).toBe(200);
        });
    });

    describe('a stream already open', () => {
        let runId: string;

        const follow = async (cookie: string, path: string) => {
            const answer = await app.request(path, { headers: { cookie } });
            expect(answer.status).toBe(200);
            const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader();
            const stream = { text: '', closed: false, cancel: () => reader.cancel() };
            void (async () => {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) {
                        stream.closed = true;
                        return;
                    }
                    stream.text += value;
                }
            })();
            return stream;
        };
        const until = async (what: () => boolean) => {
            const end = Date.now() + 2_000;
            while (!what() && Date.now() < end) {
                await Bun.sleep(5);
            }
            return what();
        };
        const publish = (id: string, to = workspaceId) => workspaceRunEvents.publish(to, { id, rootId: id, status: 'queued' });
        const paths = () => ['/runs/events', `/runs/${runId}/events`, '/workers/events'];
        const followAll = (cookie: string) => Promise.all(paths().map(path => follow(cookie, path)));

        beforeEach(async () => {
            runId = crypto.randomUUID();
            await db.query(
                `INSERT INTO runs (id, workspace_id, flow_id, mode, draft_hash, status, trigger)
                 VALUES ($1, $2, $3, 'execution', 'x', 'running', 'manual')`,
                [runId, workspaceId, crypto.randomUUID()],
            );
        });

        test('goes on while nothing changed, whoever else signs out', async () => {
            const [cookie, bias] = [await session(), await session('bia@example.com')];
            const streams = await followAll(cookie);
            await call(bias, 'POST', '/auth/sign-out');
            await Bun.sleep(300);
            expect(streams.map(s => s.closed)).toEqual([false, false, false]);
            publish('still-here');
            expect(await until(() => streams[0]!.text.includes('still-here'))).toBe(true);
            await Promise.all(streams.map(s => s.cancel()));
        });

        const ends: [string, (cookie: string) => Promise<unknown>][] = [
            ['a sign-out', cookie => call(cookie, 'POST', '/auth/sign-out')],
            ['the session ended from another one', async () => call(await session(), 'POST', '/auth/sessions/end-others')],
            ['a removal from the workspace', () => db.query('DELETE FROM workspace_members WHERE user_id = $1', [ana])],
            [
                'the 30 days, the person at the page all along',
                async cookie => {
                    for (let day = 0; day < 29; day++) {
                        clock += DAY;
                        await renew(cookie);
                    }
                    clock += DAY;
                },
            ],
            ['7 days with nobody at the page', async () => (clock += 7 * DAY)],
        ];
        for (const [what, end] of ends) {
            test(`is closed after ${what}`, async () => {
                const cookie = await session();
                const streams = await followAll(cookie);
                expect(await until(() => streams[0]!.text.includes('ready') && streams[2]!.text.includes('workers'))).toBe(true);
                await end(cookie);
                await until(() => streams.every(s => s.closed));
                expect(streams.map(s => s.closed)).toEqual([true, true, true]);
                publish('too-late');
                await Bun.sleep(20);
                expect(streams[0]!.text).not.toContain('too-late');
            });
        }

        test('opened again after a removal, says nothing of that workspace and goes on with the others', async () => {
            const other = crypto.randomUUID();
            await insertWorkspace(db, other);
            await insertMember(db, other, { id: ana });
            const cookie = await session();
            const before = await follow(cookie, '/runs/events');
            await db.query('DELETE FROM workspace_members WHERE user_id = $1 AND workspace_id = $2', [ana, workspaceId]);
            expect(await until(() => before.closed)).toBe(true);
            const after = await follow(cookie, '/runs/events');
            publish('not-yours');
            publish('yours', other);
            expect(await until(() => after.text.includes('yours'))).toBe(true);
            expect(after.text).not.toContain('not-yours');
            expect((await call(cookie, 'GET', `/runs/${runId}/events`)).status).toBe(404);
            await after.cancel();
        });

        test('is closed when the role changes, but not the one of a run the user still sees', async () => {
            const streams = await followAll(await session());
            await insertMember(db, workspaceId, { id: ana, role: 'viewer' });
            expect(await until(() => streams[0]!.closed && streams[2]!.closed)).toBe(true);
            await Bun.sleep(150);
            expect(streams[1]!.closed).toBe(false);
            await streams[1]!.cancel();
        });

        /** the app on a database that leaves some reads with no answer, while `hangs` says so */
        const withHangingReads = (hangs: (sql: string) => boolean) => {
            const slow: Database = {
                ...db,
                query: (sql, params) => (hangs(sql) ? new Promise(() => {}) : db.query(sql, params)),
            };
            app = createApp(slow, 'DEV', undefined, undefined, { editorUrl: EDITOR, now: () => new Date(clock), streamCheckMs: 40 });
        };

        test('goes on after one slow check, and is closed when none answers', async () => {
            let hanging = 0;
            withHangingReads(sql => sql.includes('FROM sessions') && hanging-- > 0);
            const stream = await follow(await session(), `/runs/${runId}/events`);
            hanging = 1;
            expect(await until(() => hanging < 0)).toBe(true);
            await Bun.sleep(200);
            expect(stream.closed).toBe(false);
            hanging = 1_000;
            expect(await until(() => stream.closed)).toBe(true);
        });

        test('is closed even while a run is still being read', async () => {
            const cookie = await session();
            let runReads = 0;
            withHangingReads(sql => sql.includes('FROM runs WHERE id = $1 AND workspace_id') && ++runReads === 2);
            const stream = await follow(cookie, `/runs/${runId}/events`);
            expect(await until(() => runReads === 2)).toBe(true);
            await call(cookie, 'POST', '/auth/sign-out');
            expect(await until(() => stream.closed)).toBe(true);
        });

        test("of a run goes on when its workspace is archived, as the run's page does; the lists' stream is closed", async () => {
            const cookie = await session();
            const streams = await followAll(cookie);
            await db.query('UPDATE workspaces SET deleted_at = now() WHERE id = $1', [workspaceId]);
            expect(await until(() => streams[0]!.closed)).toBe(true);
            await Bun.sleep(150);
            expect(streams[1]!.closed).toBe(false);
            expect((await call(cookie, 'GET', `/runs/${runId}`)).status).toBe(200);
            await streams[1]!.cancel();
        });

        test('is checked often enough to close within 5 seconds, a slow answer included', () => {
            expect(STREAM_CHECK_MS * 2).toBeLessThan(5_000);
        });
    });
});
