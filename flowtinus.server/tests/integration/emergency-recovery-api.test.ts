import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { makeEmergencyLink, needsEmergencyRecovery } from '#features/authentication/emergency-recovery';
import { hasPassword, setPassword } from '#features/authentication/password';
import { endSessionsOfRemovedMethods } from '#features/authentication/session';
import { SESSION_LIMITS } from '#shared/config/session-limits';
import type { OidcProvider, SignInMethods } from '#shared/config/sign-in-methods';
import { openDatabase, type Database } from '#shared/database/database';
import { createLogger } from '#shared/logging/logger';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { CLIENT, fakeOidc, type FakeOidc } from '../helpers/fake-oidc';
import { insertMember, insertUser, insertWorkspace, workspaceHandleOf } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'another horse battery';
const MINUTE = 60_000;
const COOKIE = '__Host-flowtinus';

const EMERGENCY = new Set([
    'POST /auth/emergency/read',
    'POST /auth/emergency',
    'GET /auth/emergency/session',
    'DELETE /auth/emergency/session',
    'POST /auth/emergency/session/password',
    'POST /auth/emergency/session/oidc/:method/start',
    'POST /auth/emergency/session/server-admin',
]);

/** what anyone reaches with no session at all */
const PUBLIC = new Set([
    'GET /health',
    ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => `${method} /wh/:id`),
    'GET /auth/methods',
    'GET /auth/setup',
    'POST /auth/setup',
    'POST /auth/invitation/read',
    'POST /auth/invitation',
    'POST /auth/recovery/read',
    'POST /auth/recovery',
    'POST /auth/password',
    'POST /auth/oidc/:method/start',
    'GET /auth/oidc/:method/return',
    'POST /auth/sign-out',
]);

describe('the emergency recovery', () => {
    let db: Database;
    let company: FakeOidc;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let methods: SignInMethods;
    let lines: string[];
    let count = 0;

    const configure = (password: boolean, withProvider: boolean) => {
        const provider: OidcProvider = {
            id: 'company',
            name: 'Company',
            issuer: company.issuer,
            ...CLIENT,
            trustEmailWhenUnverifiedClaimMissing: false,
            linkByEmail: false,
            provision: false,
        };
        methods = { password, providers: withProvider ? [provider] : [] };
        const logger = createLogger({ service: 'api', level: 'debug', format: 'json', write: line => void lines.push(line) });
        app = createApp(db, 'DEV', undefined, logger, { editorUrl: 'http://localhost', now: () => new Date(clock), signIn: methods });
    };
    const browser = () => new Browser(() => app);
    const newUser = async (isAdmin = false) => {
        const id = await insertUser(db, 'Ana', isAdmin);
        await setPassword(db, id, PASSWORD);
        return { id, email: `${id}@example.com` };
    };
    const signIn = async (email: string, password = PASSWORD, from = browser()) => {
        const { status } = await from.post('/auth/password', { email, password });
        return { status, from };
    };
    const linkFor = async (email: string) => {
        const made = await makeEmergencyLink(db, email, new Date(clock));
        if ('refused' in made) {
            throw new Error(made.refused);
        }
        return made.token;
    };
    const open = async (email: string, from = browser()) => {
        expect((await from.post('/auth/emergency', { token: await linkFor(email) })).status).toBe(200);
        return from;
    };
    const session = (from: Browser) => from.get('/auth/emergency/session');
    const deactivate = (id: string) => db.query("UPDATE users SET status = 'deactivated', is_admin = false WHERE id = $1", [id]);
    const startRecovery = async (from: Browser) => {
        const { status, body } = await from.post('/auth/emergency/session/oidc/company/start');
        expect(status).toBe(200);
        return body.url as string;
    };
    const events = async () =>
        db.query<{ action: string; result: string; actor_kind: string; actor_id: string | null; target_id: string; details: object }>(
            'SELECT action, result, actor_kind, actor_id, target_id, details FROM audit_events ORDER BY id',
        );
    const actions = async () => (await events()).map(e => e.action);

    /** the statuses of every route of the app, asked with this cookie */
    const everyRoute = async (cookie: string) => {
        const routes = new Set(
            app.routes.flatMap(({ method, path }) =>
                (method === 'ALL' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [method]).map(m => `${m} ${path}`),
            ),
        );
        const answers = new Map<string, { status: number; code: string | undefined }>();
        for (const route of routes) {
            if (EMERGENCY.has(route) || PUBLIC.has(route)) {
                continue;
            }
            const [method, path] = route.split(' ') as [string, string];
            const answer = await app.request(
                path
                    .replace(':workspace', workspaceHandleOf(WORKSPACE))
                    .replace(':method', 'company')
                    .replace(/:\w+(\{[^}]*\})?/g, crypto.randomUUID())
                    .replaceAll('*', 'anything'),
                {
                    method,
                    headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
                    body: method === 'GET' ? undefined : '{}',
                },
            );
            const body = (await answer.json().catch(() => undefined)) as any;
            answers.set(route, { status: answer.status, code: body?.error?.code });
        }
        return answers;
    };
    const WORKSPACE = crypto.randomUUID();

    beforeAll(async () => {
        [db, company] = await Promise.all([openDatabase('memory://'), fakeOidc()]);
        await insertWorkspace(db, WORKSPACE);
    });
    afterAll(async () => {
        await Promise.all([db.close(), company.stop()]);
    });
    beforeEach(async () => {
        clock = Date.now();
        lines = [];
        await db.exec(
            'DELETE FROM sign_in_attempts; DELETE FROM emergency_recovery; DELETE FROM audit_events; DELETE FROM sessions; UPDATE users SET is_admin = false; UPDATE server_setup SET done_at = now()',
        );
        configure(true, true);
    });

    describe('the link', () => {
        test('is not used up by reading it, and is by opening the session', async () => {
            const { email } = await newUser();
            const token = await linkFor(email.toUpperCase());
            const from = browser();
            for (let i = 0; i < 2; i++) {
                const read = await from.post('/auth/emergency/read', { token });
                expect(read.body).toEqual({ name: 'Ana', email, status: 'active', isAdmin: false });
                expect(read.headers.get('set-cookie')).toBeNull();
            }
            expect((await session(from)).status).toBe(404);
            expect((await from.post('/auth/emergency', { token })).status).toBe(200);
            expect((await session(from)).body.user).toEqual({ name: 'Ana', email, status: 'active', isAdmin: false });
            for (const path of ['/auth/emergency/read', '/auth/emergency']) {
                expect((await browser().post(path, { token })).status).toBe(404);
            }
        });

        test('is good for 15 minutes', async () => {
            const { email } = await newUser();
            const token = await linkFor(email);
            clock += 15 * MINUTE;
            expect((await browser().post('/auth/emergency', { token })).status).toBe(404);
            clock -= 1;
            expect((await browser().post('/auth/emergency', { token })).status).toBe(200);
        });

        test('voids the one before and ends the session that one opened, whoever they were of', async () => {
            const [ana, bia] = [await newUser(), await newUser()];
            const first = await linkFor(ana.email);
            const from = browser();
            const second = await linkFor(bia.email);
            expect((await from.post('/auth/emergency', { token: first })).status).toBe(404);
            expect((await from.post('/auth/emergency', { token: second })).status).toBe(200);
            await linkFor(ana.email);
            expect((await session(from)).status).toBe(404);
        });

        test('is refused with no token, a wrong one or one that is not a text', async () => {
            for (const [token, status] of [
                [undefined, 400],
                ['', 400],
                [1, 400],
                ['a\0b', 400],
                ['wrong', 404],
            ] as const) {
                expect((await browser().post('/auth/emergency', { token })).status).toBe(status);
            }
        });

        test('is made only for someone who has signed in before, by their current email', async () => {
            const now = new Date(clock);
            expect(await makeEmergencyLink(db, 'nobody@example.com', now)).toEqual({ refused: 'unknown-email' });

            const { id, email } = await newUser();
            await db.query('UPDATE users SET email = $2 WHERE id = $1', [id, `new-${email}`]);
            expect(await makeEmergencyLink(db, email, now)).toEqual({ refused: 'unknown-email' });

            await db.query("UPDATE users SET status = 'invited', activated_at = NULL WHERE id = $1", [id]);
            expect(await makeEmergencyLink(db, `new-${email}`, now)).toEqual({ refused: 'never-active' });
            await db.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [id]);
            expect(await makeEmergencyLink(db, `new-${email}`, now)).toEqual({ refused: 'never-active' });

            await db.query('UPDATE server_setup SET done_at = NULL');
            expect(await makeEmergencyLink(db, (await newUser()).email, now)).toEqual({ refused: 'not-set-up' });
            expect(await actions()).toEqual([]);
        });

        test('takes the place of the session the browser had', async () => {
            const [ana, bia] = [await newUser(), await newUser()];
            const { from } = await signIn(bia.email);
            const old = from.cookies.get(COOKIE)!;
            await open(ana.email, from);
            expect((await app.request('/me', { headers: { cookie: `${COOKIE}=${old}` } })).status).toBe(401);
            expect(await actions()).toContain('session-ended');
        });
    });

    describe('the session', () => {
        test('lasts 1 hour from its opening, whatever it is used for', async () => {
            const { email } = await newUser();
            const from = await open(email);
            const { expiresAt, secondsLeft } = (await session(from)).body;
            expect(secondsLeft).toBe(3600);
            expect(new Date(expiresAt).getTime()).toBe(clock + 60 * MINUTE);
            clock += 59 * MINUTE;
            expect((await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD })).status).toBe(200);
            expect((await from.post('/auth/sessions/current/renew')).status).toBe(401);
            expect((await session(from)).body.expiresAt).toBe(expiresAt);
            clock += MINUTE;
            expect((await session(from)).status).toBe(404);
            expect((await from.post('/auth/emergency/session/server-admin')).status).toBe(404);
        });

        test('ends when asked, on a sign-out and on a sign-in, and does not come back', async () => {
            const { email } = await newUser();
            for (const end of [
                (from: Browser) => from.send('DELETE', '/auth/emergency/session'),
                (from: Browser) => from.post('/auth/sign-out'),
                (from: Browser) => from.post('/auth/password', { email, password: PASSWORD }),
            ]) {
                const from = await open(email);
                const cookie = from.cookies.get(COOKIE)!;
                expect((await end(from)).status).toBe(200);
                const again = browser();
                again.cookies.set(COOKIE, cookie);
                expect((await session(again)).status).toBe(404);
            }
        });

        test('goes on when the server starts with other methods, while the sessions of those taken out end', async () => {
            const { email } = await newUser();
            const { from: normal } = await signIn(email);
            const from = await open(email);
            configure(false, true);
            expect((await normal.get('/me')).status).toBe(401);
            expect(await endSessionsOfRemovedMethods(db, methods, SESSION_LIMITS, new Date(clock))).toBe(1);
            expect((await session(from)).status).toBe(200);
        });

        test('is not one of the user: nor is a session of theirs an emergency one', async () => {
            const { email } = await newUser(true);
            await open(email);
            const { from } = await signIn(email);
            expect((await from.get('/auth/sessions')).body.items).toHaveLength(1);
            for (const [method, path] of [
                ['GET', ''],
                ['DELETE', ''],
                ['POST', '/password'],
                ['POST', '/oidc/company/start'],
                ['POST', '/server-admin'],
            ]) {
                expect((await from.send(method!, `/auth/emergency/session${path}`, {})).status).toBe(404);
            }
            expect((await from.get('/me')).status).toBe(200);
        });

        test('is refused by every other route of the app, before and after each of its actions', async () => {
            const { id, email } = await newUser(true);
            await insertMember(db, WORKSPACE, { id });
            const from = await open(email);
            const cookie = `${COOKIE}=${from.cookies.get(COOKIE)}`;
            const refusedEverywhere = async () => {
                const answers = await everyRoute(cookie);
                expect([...answers].filter(([, { status }]) => status !== 401)).toEqual([]);
                return answers;
            };

            const answers = await refusedEverywhere();
            for (const route of [
                'GET /me',
                'GET /workspaces',
                'POST /workspaces',
                'GET /w/:workspace/projects',
                'GET /runs/events',
                'GET /runs/:id/events',
                'GET /workers/events',
                'GET /tokens',
                'POST /tokens',
                'POST /mcp',
                'GET /admin/users',
                'GET /admin/audit',
                'PUT /admin/users/:id/server-admin',
                'PATCH /profile',
                'PUT /auth/password',
                'POST /auth/reauthenticate',
                'POST /auth/oidc/:method/link',
                'POST /auth/oidc/:method/reauthenticate',
                'POST /auth/sessions/current/renew',
            ]) {
                expect(answers.get(route), route).toMatchObject({ status: 401 });
            }

            await deactivate(id);
            expect((await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD })).status).toBe(200);
            await refusedEverywhere();
            expect((await from.post('/auth/emergency/session/server-admin')).status).toBe(200);
            await refusedEverywhere();
            expect((await session(from)).status).toBe(200);

            const { from: normal } = await signIn(email, NEW_PASSWORD);
            expect((await normal.get('/me')).status).toBe(200);
            expect((await normal.get(`/w/${workspaceHandleOf(WORKSPACE)}/projects`)).status).toBe(200);
        });

        test('its value is no personal access token', async () => {
            const { email } = await newUser(true);
            const from = await open(email);
            const authorization = `Bearer ${from.cookies.get(COOKIE)}`;
            const answer = await app.request('/mcp', {
                method: 'POST',
                headers: { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            });
            expect(answer.status).toBe(401);
        });

        test('takes no change asked by a page of another site', async () => {
            const { email } = await newUser();
            const from = await open(email);
            const answer = await app.request('/auth/emergency/session/server-admin', {
                method: 'POST',
                headers: { cookie: `${COOKIE}=${from.cookies.get(COOKIE)}`, origin: 'https://evil.example.com' },
            });
            expect(answer.status).toBe(403);
            expect((await session(from)).body.user.isAdmin).toBe(false);
        });
    });

    describe('with a password only', () => {
        beforeEach(() => configure(true, false));

        test('opening the link changes nothing of the user', async () => {
            const { id, email } = await newUser();
            await deactivate(id);
            const from = await open(email);
            expect((await session(from)).body.user).toMatchObject({ status: 'deactivated', isAdmin: false });
            expect((await signIn(email)).status).toBe(401);
        });

        test('recovering sets the password, reactivates and names nobody; naming is another action', async () => {
            const { id, email } = await newUser(true);
            await deactivate(id);
            const from = await open(email);

            const early = await from.post('/auth/emergency/session/server-admin');
            expect([early.status, early.body.error.code]).toEqual([409, 'conflict']);

            expect((await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD })).status).toBe(200);
            expect((await session(from)).body.user).toMatchObject({ status: 'active', isAdmin: false });
            expect((await signIn(email)).status).toBe(401);
            const { from: normal } = await signIn(email, NEW_PASSWORD);
            expect((await normal.get('/me')).body).toMatchObject({ id, isAdmin: false });
            expect((await normal.get('/admin/users')).status).toBe(403);

            for (let i = 0; i < 2; i++) {
                expect((await from.post('/auth/emergency/session/server-admin')).status).toBe(200);
            }
            expect((await normal.get('/admin/users')).status).toBe(200);
            expect((await actions()).filter(action => action === 'server-admin-given')).toHaveLength(1);
        });

        test('naming an active user leaves their password and sessions', async () => {
            const { email } = await newUser();
            const { from: normal } = await signIn(email);
            const from = await open(email);
            expect((await from.post('/auth/emergency/session/server-admin')).status).toBe(200);
            expect((await normal.get('/me')).body.isAdmin).toBe(true);
            expect((await signIn(email)).status).toBe(200);
        });

        test('recovering ends the sessions the user had, and the wait of their wrong passwords', async () => {
            const { email } = await newUser();
            const { from: normal } = await signIn(email);
            for (let i = 0; i < 5; i++) {
                await signIn(email, 'a wrong password of theirs');
            }
            expect((await signIn(email)).status).toBe(429);
            const from = await open(email);
            expect((await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD })).status).toBe(200);
            expect((await normal.get('/me')).status).toBe(401);
            expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);
        });

        test('a password refused changes nothing', async () => {
            const { id, email } = await newUser();
            await deactivate(id);
            const from = await open(email);
            for (const password of ['too short', '', undefined]) {
                expect((await from.post('/auth/emergency/session/password', { password })).status).toBe(400);
            }
            expect((await session(from)).body.user.status).toBe('deactivated');
            expect(await actions()).toEqual(['emergency-recovery-created', 'emergency-recovery-used']);
        });
    });

    describe('with OIDC only', () => {
        beforeEach(() => configure(false, true));

        test('recovers by linking an identity, reactivating the user, and sets no password', async () => {
            const { id, email } = await newUser(true);
            await db.query('DELETE FROM user_passwords WHERE user_id = $1', [id]);
            await deactivate(id);
            const from = await open(email);
            const refused = await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD });
            expect([refused.status, await hasPassword(db, id)]).toEqual([409, false]);

            const sub = `person-${++count}`;
            const claims = { sub, email: 'elsewhere@example.com', email_verified: false };
            const address = await startRecovery(from);
            expect(new URL(address).searchParams.get('prompt')).toBe('login');
            expect(await from.comeBack(company.signIn(address, { claims }))).toBe('/emergency?done=true');
            expect((await session(from)).body.user).toMatchObject({ status: 'active', isAdmin: false });
            expect((await from.post('/auth/emergency/session/server-admin')).status).toBe(200);

            const normal = browser();
            await normal.comeBack(company.signIn(await normal.startSignIn('company', { purpose: 'sign-in' }), { claims }));
            expect((await normal.get('/me')).body).toMatchObject({ id, email, isAdmin: true });
            expect((await normal.get('/auth/methods')).body.password).toBe(false);
        });

        test('the return is only for the session and the browser that asked', async () => {
            const { id, email } = await newUser();
            await deactivate(id);
            const signedInAt = (address: string) => company.signIn(address, { claims: { sub: `person-${++count}` } });
            const VOID = '/emergency?refused=session-changed';

            const from = await open(email);
            const other = browser();
            other.cookies.set(COOKIE, from.cookies.get(COOKIE)!);
            expect(await other.comeBack(signedInAt(await startRecovery(from)))).toBe('/emergency?refused=expired');

            const ended = await startRecovery(from);
            await from.send('DELETE', '/auth/emergency/session');
            expect(await from.comeBack(signedInAt(ended))).toBe(VOID);

            await open(email, from);
            const ofBefore = await startRecovery(from);
            await open(email, from);
            expect(await from.comeBack(signedInAt(ofBefore))).toBe(VOID);

            const late = await startRecovery(from);
            clock += 60 * MINUTE;
            expect(await from.comeBack(signedInAt(late))).toBe('/emergency?refused=expired');
            clock -= 5 * MINUTE;
            const over = await startRecovery(from);
            clock += 5 * MINUTE;
            expect(await from.comeBack(signedInAt(over))).toBe(VOID);
            expect(await db.query('SELECT status FROM users WHERE id = $1', [id])).toEqual([{ status: 'deactivated' }]);
        });

        test('an identity of another user is refused, and nobody is reactivated', async () => {
            const [ana, bia] = [await newUser(), await newUser()];
            const sub = `person-${++count}`;
            const first = await open(bia.email);
            await first.comeBack(company.signIn(await startRecovery(first), { claims: { sub } }));
            await deactivate(ana.id);
            const from = await open(ana.email);
            const page = await from.comeBack(company.signIn(await startRecovery(from), { claims: { sub } }));
            expect(page).toBe('/emergency?refused=identity-taken');
            expect((await session(from)).body.user.status).toBe('deactivated');
            expect((await events()).at(-1)).toMatchObject({
                action: 'recovery-used',
                result: 'failure',
                actor_id: ana.id,
                target_id: ana.id,
                details: { by: 'emergency', method: 'company', refused: 'identity-taken' },
            });
        });
    });

    test('is on the record, and no link, cookie or password is in it, in the database or in the log', async () => {
        const { id, email } = await newUser();
        await deactivate(id);
        const token = await linkFor(email);
        const from = browser();
        await from.post('/auth/emergency/read', { token });
        await from.post('/auth/emergency', { token });
        await from.post('/auth/emergency/session/password', { password: NEW_PASSWORD });
        await from.post('/auth/emergency/session/server-admin');
        const own = { result: 'success', actor_kind: 'user', actor_id: id, target_id: id };
        const recorded = await events();
        expect(recorded).toMatchObject([
            { action: 'emergency-recovery-created', result: 'success', actor_kind: 'command', actor_id: null, target_id: id },
            { action: 'emergency-recovery-used', ...own },
            { action: 'user-reactivated', ...own, details: { by: 'emergency' } },
            { action: 'recovery-used', ...own, details: { by: 'emergency' } },
            { action: 'server-admin-given', ...own, details: { by: 'emergency' } },
        ]);
        const kept = JSON.stringify([
            await db.query('SELECT * FROM audit_events'),
            await db.query('SELECT * FROM emergency_recovery'),
            lines,
        ]);
        expect(lines.join()).toContain('/auth/emergency/session/password');
        for (const secret of [token, from.cookies.get(COOKIE)!, NEW_PASSWORD]) {
            expect(kept).not.toContain(secret);
        }
        expect(lines.join()).not.toContain(email);
    });

    test('is needed when no active server admin has a method of the server, and not before the setup', async () => {
        const needed = () => needsEmergencyRecovery(db, methods);
        expect(await needed()).toBe(true);
        const { id } = await newUser(true);
        expect(await needed()).toBe(false);
        configure(false, true);
        expect(await needed()).toBe(true);
        await db.query(
            "INSERT INTO external_identities (issuer, subject, user_id, method, created_at) VALUES ($1, $2, $3, 'company', now())",
            [company.issuer, `person-${++count}`, id],
        );
        expect(await needed()).toBe(false);
        await deactivate(id);
        expect(await needed()).toBe(true);
        await db.query('UPDATE server_setup SET done_at = NULL');
        expect(await needed()).toBe(false);
    });

    test('there is none on a local server', async () => {
        const local = createApp(db, 'LOCAL', undefined, undefined, { git: { localRepo: import.meta.dir } });
        for (const [method, path] of [
            ['POST', ''],
            ['POST', '/read'],
            ['GET', '/session'],
        ]) {
            const answer = await local.request(`/auth/emergency${path}`, { method });
            expect(answer.status).toBe(409);
        }
    });
});
