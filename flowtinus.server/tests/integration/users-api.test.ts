import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { setPassword } from '#features/authentication/password';
import { fireDueSchedules } from '#features/schedules/fire-schedules';
import { openDatabase, type Database } from '#shared/database/database';
import { createLogger } from '#shared/logging/logger';
import { createApp } from '../../api/app';
import { cookieOf, postSignIn } from '../helpers/signed-in';
import { insertMember, insertUser, workspaceHandleOf } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'another horse, another battery';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

describe('the life of a user', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let root: string;
    let rootCookie: string;
    let count = 0;

    const newEmail = (name = 'person') => `${name}${++count}@example.com`;
    const call = async (cookie: string, method: string, path: string, body?: unknown) => {
        const answer = await app.request(path, {
            method,
            headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: answer.status, cookie: cookieOf(answer), body: (await answer.json()) as any };
    };
    const asRoot = (method: string, path: string, body?: unknown) => call(rootCookie, method, path, body);
    const signIn = (email: string, password = PASSWORD) => postSignIn(app, { email, password });
    const invite = async (email = newEmail(), name = 'Ana') => {
        const { status, body } = await asRoot('POST', '/admin/users', { name, email });
        expect(status).toBe(201);
        return { id: body.id as string, email, token: body.link.token as string };
    };
    const accept = (token: string, password = PASSWORD) => call('', 'POST', '/auth/invitation', { token, password });
    const recover = (token: string, password = NEW_PASSWORD) => call('', 'POST', '/auth/recovery', { token, password });
    const active = async (name = 'Ana') => {
        const invited = await invite(newEmail(name.toLowerCase()), name);
        const accepted = await accept(invited.token);
        expect(accepted.status).toBe(200);
        return { id: invited.id, email: invited.email, cookie: accepted.cookie };
    };
    const find = async (email: string, filters = '') =>
        (await asRoot('GET', `/admin/users?search=${encodeURIComponent(email)}${filters}`)).body.items as any[];
    const actionsOn = async (id: string) => {
        const [user] = await db.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [id]);
        return ((await asRoot('GET', `/admin/audit?user=${user!.email}`)).body.items as { action: string }[]).map(e => e.action);
    };
    const newWorkspace = async (members: [id: string, role: 'admin' | 'editor' | 'viewer'][]) => {
        const id = crypto.randomUUID();
        await db.query('INSERT INTO workspaces (id, handle, name) VALUES ($1, $2, $2)', [id, workspaceHandleOf(id)]);
        for (const [user, role] of members) {
            await insertMember(db, id, { id: user, role });
        }
        return { id, handle: workspaceHandleOf(id), path: `/w/${workspaceHandleOf(id)}` };
    };
    const mcp = async (token: string) =>
        (
            await app.request('/mcp', {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${token}`,
                    'content-type': 'application/json',
                    accept: 'application/json, text/event-stream',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            })
        ).status;
    const newToken = async (cookie: string) =>
        (await call(cookie, 'POST', '/tokens', { name: 'agent', scopes: ['flows:read'] })).body.token as string;

    beforeAll(async () => {
        db = await openDatabase('memory://');
    });
    afterAll(() => db.close());
    beforeEach(async () => {
        clock = Date.now();
        app = createApp(db, 'DEV', undefined, undefined, { now: () => new Date(clock), streamCheckMs: 40 });
        await db.query('DELETE FROM sign_in_attempts');
        await db.query('UPDATE users SET is_admin = false');
        root = await insertUser(db, 'Root', true);
        await setPassword(db, root, PASSWORD);
        rootCookie = cookieOf(await signIn(`${root}@example.com`));
    });

    describe('an invitation', () => {
        test('makes an invited user, who becomes active and signed in with a password of their own', async () => {
            const { id, email, token } = await invite();
            expect(await find(email)).toMatchObject([
                {
                    id,
                    name: 'Ana',
                    email,
                    status: 'invited',
                    isAdmin: false,
                    everActive: false,
                    invitationExpiresAt: new Date(clock + 7 * DAY).toISOString(),
                },
            ]);
            const accepted = await accept(token);
            expect(accepted).toMatchObject({ status: 200, body: { userId: id } });
            expect((await call(accepted.cookie, 'GET', '/me')).body).toMatchObject({ id, email, isAdmin: false, workspaces: [] });
            expect((await signIn(email)).status).toBe(200);
            expect(await find(email)).toMatchObject([{ status: 'active', everActive: true, invitationExpiresAt: null }]);
            expect(await actionsOn(id)).toEqual(['sign-in', 'sign-in', 'invitation-accepted', 'invitation-created']);
        });

        test('is not used up by opening its page, nor by a password the rules refuse, and works once', async () => {
            const { email, token } = await invite();
            for (let i = 0; i < 2; i++) {
                expect(await call('', 'POST', '/auth/invitation/read', { token })).toMatchObject({
                    status: 200,
                    body: { name: 'Ana', email },
                });
            }
            expect((await accept(token, 'short')).body.error.fields).toHaveProperty('password');
            expect((await accept(token)).status).toBe(200);
            const again = await accept(token, NEW_PASSWORD);
            expect(again).toMatchObject({ status: 404, cookie: '' });
            expect((await call('', 'POST', '/auth/invitation/read', { token })).status).toBe(404);
            expect((await signIn(email, NEW_PASSWORD)).status).toBe(401);
        });

        test('lasts 7 days; an expired one leaves the user invited, and a new link voids the one before', async () => {
            const { id, email, token } = await invite();
            clock += 7 * DAY;
            expect((await accept(token)).status).toBe(404);
            clock -= 1;
            expect((await call('', 'POST', '/auth/invitation/read', { token })).status).toBe(200);
            clock += 1;
            rootCookie = cookieOf(await signIn(`${root}@example.com`));
            expect(await find(email)).toMatchObject([{ status: 'invited' }]);
            const first = await asRoot('POST', `/admin/users/${id}/invitation`);
            const second = await asRoot('POST', `/admin/users/${id}/invitation`);
            expect((await accept(first.body.link.token)).status).toBe(404);
            expect((await accept(second.body.link.token)).status).toBe(200);
            expect((await asRoot('POST', `/admin/users/${id}/invitation`)).status).toBe(409);
        });

        test('corrected: the link is void, the handle made again, and the wrong email is free for another', async () => {
            const wrong = newEmail('wrong');
            const right = newEmail('right');
            const { id, token } = await invite(wrong);
            const corrected = await asRoot('PUT', `/admin/users/${id}/email`, { email: right });
            expect(corrected.status).toBe(200);
            expect((await accept(token)).status).toBe(404);
            const [user] = await find(right);
            expect(user).toMatchObject({ id, handle: right.replace('@example.com', '_example') });
            expect((await invite(wrong)).id).not.toBe(id);
            expect((await accept(corrected.body.link.token)).status).toBe(200);
            await asRoot('PUT', `/admin/users/${id}/email`, { email: newEmail('later') });
            const [{ handle }] = (await db.query('SELECT handle FROM users WHERE id = $1', [id])) as [{ handle: string }];
            expect(handle).toBe(user.handle);
            expect(JSON.stringify((await asRoot('GET', '/admin/audit?action=invitation-corrected')).body)).not.toContain(`"${wrong}"`);
        });

        test('cancelled: the link is void and the user deactivated; reactivated, they are invited again and need a new link', async () => {
            const { id, email, token } = await invite();
            expect((await asRoot('POST', `/admin/users/${id}/deactivate`)).status).toBe(409);
            expect((await asRoot('DELETE', `/admin/users/${id}/invitation`)).body).toEqual({ status: 'deactivated' });
            expect((await accept(token)).status).toBe(404);
            expect((await asRoot('POST', `/admin/users/${id}/invitation`)).status).toBe(409);
            expect((await asRoot('POST', `/admin/users/${id}/reactivate`)).body).toEqual({ status: 'invited' });
            expect((await accept(token)).status).toBe(404);
            expect(await find(email)).toMatchObject([{ status: 'invited', invitationExpiresAt: null }]);
            const { body } = await asRoot('POST', `/admin/users/${id}/invitation`);
            expect((await accept(body.link.token)).status).toBe(200);
            expect((await actionsOn(id)).slice(2)).toEqual([
                'invitation-resent',
                'user-reactivated',
                'invitation-cancelled',
                'invitation-created',
            ]);
        });

        test('is refused for an email another user has, whatever the case, and for one that is none', async () => {
            const { email } = await active();
            const answer = await asRoot('POST', '/admin/users', { name: 'Other', email: email.toUpperCase() });
            expect(answer).toMatchObject({ status: 409, body: { error: { fields: { email: 'Already in use' } } } });
            expect((await asRoot('POST', '/admin/users', { name: ' ', email: 'no email' })).body.error.fields).toEqual({
                name: 'Required',
                email: 'Not an email',
            });
        });

        test('its user may join a workspace before the first sign-in', async () => {
            const bia = await active('Bia');
            const workspace = await newWorkspace([[bia.id, 'admin']]);
            const { email, token } = await invite();
            expect(await call(bia.cookie, 'POST', `${workspace.path}/members`, { email, role: 'editor' })).toMatchObject({
                status: 201,
                body: { status: 'invited' },
            });
            const { cookie } = await accept(token);
            expect((await call(cookie, 'GET', '/me')).body.workspaces).toMatchObject([{ handle: workspace.handle, role: 'editor' }]);
        });
    });

    describe('an access recovery', () => {
        test('sets a new password once, within the hour, and ends every session', async () => {
            const ana = await active();
            const other = cookieOf(await signIn(ana.email));
            const first = (await asRoot('POST', `/admin/users/${ana.id}/recovery`)).body.link;
            const { token, expiresAt } = (await asRoot('POST', `/admin/users/${ana.id}/recovery`)).body.link;
            expect(expiresAt).toBe(new Date(clock + HOUR).toISOString());
            expect((await recover(first.token)).status).toBe(404);
            expect((await call('', 'POST', '/auth/recovery/read', { token })).body).toEqual({ name: 'Ana', email: ana.email });
            expect((await recover(token, 'short')).status).toBe(400);
            clock += HOUR;
            expect((await recover(token)).status).toBe(404);
            clock -= 1;
            expect((await call(ana.cookie, 'GET', '/me')).status).toBe(200);
            expect((await recover(token)).status).toBe(200);
            for (const cookie of [ana.cookie, other]) {
                expect((await call(cookie, 'GET', '/me')).status).toBe(401);
            }
            expect((await signIn(ana.email)).status).toBe(401);
            expect((await signIn(ana.email, NEW_PASSWORD)).status).toBe(200);
            expect((await recover(token, PASSWORD)).status).toBe(404);
            expect((await actionsOn(ana.id)).filter(a => a.startsWith('recovery'))).toEqual([
                'recovery-used',
                'recovery-created',
                'recovery-created',
            ]);
        });

        test('lifts the wait their wrong passwords started', async () => {
            const ana = await active();
            for (let i = 0; i < 6; i++) {
                await signIn(ana.email, 'not the password');
            }
            expect((await signIn(ana.email)).status).toBe(429);
            await recover((await asRoot('POST', `/admin/users/${ana.id}/recovery`)).body.link.token);
            expect((await signIn(ana.email, NEW_PASSWORD)).status).toBe(200);
        });

        test('is for an active user only, and its link is no invitation', async () => {
            const invited = await invite();
            expect((await asRoot('POST', `/admin/users/${invited.id}/recovery`)).status).toBe(409);
            expect((await recover(invited.token)).status).toBe(404);
            const ana = await active();
            const { token } = (await asRoot('POST', `/admin/users/${ana.id}/recovery`)).body.link;
            expect((await accept(token)).status).toBe(404);
            await asRoot('POST', `/admin/users/${ana.id}/deactivate`);
            expect((await asRoot('POST', `/admin/users/${ana.id}/recovery`)).status).toBe(409);
            await asRoot('POST', `/admin/users/${ana.id}/reactivate`);
            expect((await recover(token)).status).toBe(404);
        });
    });

    describe('a deactivation', () => {
        test('ends sessions, tokens and privilege for good; reactivated, the workspaces and the password are back', async () => {
            const ana = await active();
            await asRoot('PUT', `/admin/users/${ana.id}/server-admin`, { isAdmin: true });
            const workspace = await newWorkspace([[ana.id, 'editor']]);
            const token = await newToken(ana.cookie);
            expect(await mcp(token)).toBe(200);

            expect((await asRoot('POST', `/admin/users/${ana.id}/deactivate`)).status).toBe(200);
            expect((await call(ana.cookie, 'GET', '/me')).status).toBe(401);
            expect(await mcp(token)).toBe(401);
            expect(await find(ana.email)).toMatchObject([{ status: 'deactivated', isAdmin: false }]);

            expect((await asRoot('POST', `/admin/users/${ana.id}/reactivate`)).body).toEqual({ status: 'active' });
            expect((await call(ana.cookie, 'GET', '/me')).status).toBe(401);
            expect(await mcp(token)).toBe(401);
            const cookie = cookieOf(await signIn(ana.email));
            expect((await call(cookie, 'GET', '/me')).body).toMatchObject({
                id: ana.id,
                isAdmin: false,
                workspaces: [{ handle: workspace.handle, role: 'editor' }],
            });
            expect((await call(cookie, 'GET', '/tokens')).body.items).toEqual([]);
            const actions = await actionsOn(ana.id);
            expect(actions.slice(actions.indexOf('user-reactivated'), actions.indexOf('server-admin-given'))).toEqual([
                'user-reactivated',
                'session-ended',
                'server-admin-taken',
                'user-deactivated',
            ]);
        });

        test('refuses the user even with a session and a token still there', async () => {
            const ana = await active();
            const token = await newToken(ana.cookie);
            await db.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [ana.id]);
            expect((await call(ana.cookie, 'GET', '/me')).status).toBe(401);
            expect(await mcp(token)).toBe(401);
        });

        test('closes the streams already open', async () => {
            const ana = await active();
            await newWorkspace([[ana.id, 'viewer']]);
            for (const path of ['/runs/events', '/workers/events']) {
                const cookie = cookieOf(await signIn(ana.email));
                const stream = (await app.request(path, { headers: { cookie } })).text();
                await asRoot('POST', `/admin/users/${ana.id}/deactivate`);
                expect(await Promise.race([stream.then(() => 'closed'), Bun.sleep(2_000).then(() => 'open')]), path).toBe('closed');
                await asRoot('POST', `/admin/users/${ana.id}/reactivate`);
            }
        });

        test('says which workspaces it leaves without an active admin, before and after, and does not block', async () => {
            const [ana, bia, invited] = [await active(), await active('Bia'), await invite()];
            const alone = await newWorkspace([
                [ana.id, 'admin'],
                [bia.id, 'editor'],
                [invited.id, 'admin'],
            ]);
            await newWorkspace([
                [ana.id, 'admin'],
                [bia.id, 'admin'],
            ]);
            const left = { withoutAdmin: [{ handle: alone.handle, name: alone.handle }] };
            expect((await asRoot('GET', `/admin/users/${ana.id}/deactivation`)).body).toEqual(left);
            expect(await asRoot('POST', `/admin/users/${ana.id}/deactivate`)).toMatchObject({ status: 200, body: left });
        });

        test('stops none of what they set up: runs, deployments, webhooks and schedules go on', async () => {
            const ana = await active();
            const { path } = await newWorkspace([[ana.id, 'admin']]);
            await db.query(
                "INSERT INTO supervisors (id, tags, workers, host) VALUES ('sup-users', '{default}', 1, 'test') ON CONFLICT DO NOTHING",
            );
            const asAna = async (method: string, to: string, body?: unknown) => {
                const answer = await call(ana.cookie, method, `${path}${to}`, body);
                expect(answer.status, `${to} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
                return answer.body;
            };
            const project = await asAna('POST', '/projects', { name: 'Sales' });
            const flow = await asAna('POST', `/projects/${project.id}/flows`, { name: 'Orders' });
            await asAna('POST', `/flows/${flow.id}/deploy`);
            const { webhook, token } = await asAna('POST', `/flows/${flow.id}/webhooks`, { name: 'Shop' });
            const schedule = await asAna('POST', `/flows/${flow.id}/schedules`, { cron: '0 9 * * *', timezone: 'UTC' });
            const hook = async () => {
                const answer = await app.request(`/${webhook.path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
                expect(answer.status).toBe(202);
                return ((await answer.json()) as { runId: string }).runId;
            };
            const underWay = await hook();
            await asRoot('POST', `/admin/users/${ana.id}/deactivate`);
            expect(await db.query('SELECT status FROM runs WHERE id = $1', [underWay])).toEqual([{ status: 'queued' }]);
            await hook();
            await db.query('UPDATE flow_schedules SET next_fire_at = now() WHERE id = $1', [schedule.id]);
            expect((await fireDueSchedules(db)).runs).toMatchObject([{ status: 'queued', scheduleId: schedule.id }]);
        });
    });

    test('at sign-in, an invited and a deactivated user get the answer of a wrong password, after a password is checked too', async () => {
        const [ana, gone, invited] = [await active(), await active('Gone'), await invite()];
        await asRoot('POST', `/admin/users/${gone.id}/deactivate`);
        const verify = spyOn(Bun.password, 'verify');
        try {
            const answers: string[] = [];
            for (const [email, password] of [
                [ana.email, 'not the password'],
                [gone.email, PASSWORD],
                [invited.email, PASSWORD],
                [newEmail('nobody'), PASSWORD],
            ] as const) {
                verify.mockClear();
                const answer = await signIn(email, password);
                answers.push(`${answer.status} ${answer.headers.get('set-cookie')} ${await answer.text()} ${verify.mock.calls.length}`);
            }
            expect(new Set(answers).size).toBe(1);
            expect(answers[0]).toStartWith('401 null');
            expect(answers[0]).toEndWith(' 1');
        } finally {
            verify.mockRestore();
        }
    });

    describe('the last active admin', () => {
        test('of the server cannot be deactivated or demoted, not even by themselves', async () => {
            const ana = await active();
            expect((await asRoot('PUT', `/admin/users/${root}/server-admin`, { isAdmin: false })).status).toBe(409);
            expect((await asRoot('POST', `/admin/users/${root}/deactivate`)).status).toBe(409);
            await asRoot('PUT', `/admin/users/${ana.id}/server-admin`, { isAdmin: true });
            expect((await asRoot('PUT', `/admin/users/${root}/server-admin`, { isAdmin: false })).status).toBe(200);
            expect((await asRoot('GET', '/admin/users')).status).toBe(403);
            expect((await call(ana.cookie, 'GET', '/admin/users')).status).toBe(200);
        });

        test('of a workspace cannot be removed or demoted by its members, whoever else is an invited or deactivated admin', async () => {
            const [ana, gone, invited] = [await active(), await active('Gone'), await invite()];
            const { path } = await newWorkspace([
                [ana.id, 'admin'],
                [gone.id, 'admin'],
                [invited.id, 'admin'],
            ]);
            await asRoot('POST', `/admin/users/${gone.id}/deactivate`);
            expect((await call(ana.cookie, 'PATCH', `${path}/members/${ana.id}`, { role: 'editor' })).status).toBe(409);
            expect((await call(ana.cookie, 'DELETE', `${path}/members/${ana.id}`)).status).toBe(409);
            expect((await call(ana.cookie, 'DELETE', `${path}/members/${gone.id}`)).status).toBe(200);
            await accept(invited.token);
            expect((await call(ana.cookie, 'DELETE', `${path}/members/${ana.id}`)).status).toBe(200);
        });

        test('the server admin privilege is for an active user', async () => {
            const { id } = await invite();
            expect((await asRoot('PUT', `/admin/users/${id}/server-admin`, { isAdmin: true })).status).toBe(409);
        });
    });

    test('a demotion and a removal from a workspace count from the next request, in the editor routes and in the MCP', async () => {
        const [ana, bia] = [await active(), await active('Bia')];
        const { handle, path } = await newWorkspace([
            [ana.id, 'admin'],
            [bia.id, 'admin'],
        ]);
        const { token } = (await call(bia.cookie, 'POST', '/tokens', { name: 'agent', scopes: ['flows:read', 'projects:write'] })).body;
        const tool = async (name: string, args: Record<string, unknown>) => {
            const answer = await app.request('/mcp', {
                method: 'POST',
                headers: {
                    authorization: `Bearer ${token}`,
                    'content-type': 'application/json',
                    accept: 'application/json, text/event-stream',
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
            });
            const { result } = (await answer.json()) as { result: { isError?: boolean; content: { text: string }[] } };
            return result.isError ? (JSON.parse(result.content[0]!.text).error.code as string) : 'ok';
        };
        const access = async () => [
            await tool('list_projects', { workspace: handle }),
            await tool('create_project', { workspace: handle, name: newEmail() }),
            (await call(bia.cookie, 'GET', `${path}/projects`)).status,
            (await call(bia.cookie, 'POST', `${path}/projects`, { name: newEmail() })).status,
            (await call(bia.cookie, 'PATCH', path, { description: 'mine' })).status,
        ];
        expect(await access()).toEqual(['ok', 'ok', 200, 201, 200]);
        await call(ana.cookie, 'PATCH', `${path}/members/${bia.id}`, { role: 'viewer' });
        expect(await access()).toEqual(['ok', 'forbidden', 200, 403, 403]);
        await call(ana.cookie, 'DELETE', `${path}/members/${bia.id}`);
        expect(await access()).toEqual(['not-found', 'not-found', 403, 403, 403]);
    });

    describe('a server admin in a workspace', () => {
        test('sees its name and members only, and has no say there until they enter it, on the record', async () => {
            const [ana, bia] = [await active(), await active('Bia')];
            const workspace = await newWorkspace([[ana.id, 'admin']]);
            const { path } = workspace;
            const listed = ((await asRoot('GET', '/admin/workspaces')).body.items as any[]).find(w => w.id === workspace.id);
            expect(listed).toEqual({
                id: workspace.id,
                handle: workspace.handle,
                name: workspace.handle,
                archived: false,
                members: [{ userId: ana.id, name: 'Ana', email: ana.email, role: 'admin', status: 'active' }],
            });
            const attempts = async () => [
                (await asRoot('GET', `${path}/projects`)).status,
                (await asRoot('POST', `${path}/members`, { email: bia.email, role: 'editor' })).status,
                (await asRoot('PATCH', `${path}/members/${bia.id}`, { role: 'viewer' })).status,
                (await asRoot('DELETE', `${path}/members/${bia.id}`)).status,
            ];
            expect(await attempts()).toEqual([403, 403, 403, 403]);
            await insertMember(db, workspace.id, { id: root, role: 'viewer' });
            expect(await attempts()).toEqual([200, 403, 403, 403]);

            expect((await asRoot('POST', `/admin/workspaces/${workspace.id}/enter`)).body).toEqual({ handle: workspace.handle });
            expect((await asRoot('POST', `/admin/workspaces/${workspace.id}/enter`)).status).toBe(409);
            expect(await attempts()).toEqual([200, 201, 200, 200]);
            const members = (await call(ana.cookie, 'GET', `${path}/members`)).body.items as any[];
            expect(members).toContainEqual(expect.objectContaining({ userId: root, role: 'admin' }));
            expect((await asRoot('GET', `/admin/audit?action=workspace-entered&user=${root}`)).body.items).toMatchObject([
                {
                    actor: { id: root },
                    target: { id: root },
                    workspace: { handle: workspace.handle },
                    details: { from: 'viewer', to: 'admin' },
                },
            ]);
        });
    });

    describe('a changed email', () => {
        test('keeps the earlier one to its user: nobody else gets it, and nothing but git takes it', async () => {
            const ana = await active();
            const later = newEmail('later');
            expect(await asRoot('PUT', `/admin/users/${ana.id}/email`, { email: later })).toMatchObject({
                status: 200,
                body: { link: null },
            });
            expect((await call(ana.cookie, 'GET', '/me')).body.email).toBe(later);
            expect((await signIn(ana.email)).status).toBe(401);
            expect((await signIn(later)).status).toBe(200);
            const { path } = await newWorkspace([[root, 'admin']]);
            expect((await asRoot('POST', `${path}/members`, { email: ana.email, role: 'viewer' })).status).toBe(404);
            expect(await find(ana.email)).toEqual([]);
            expect((await asRoot('POST', '/admin/users', { name: 'Other', email: ana.email.toUpperCase() })).status).toBe(409);
            const bia = await active('Bia');
            expect((await asRoot('PUT', `/admin/users/${bia.id}/email`, { email: ana.email })).status).toBe(409);
            expect((await asRoot('PUT', `/admin/users/${ana.id}/email`, { email: ana.email })).status).toBe(200);
            expect((await signIn(ana.email)).status).toBe(200);
        });
    });

    test('nobody but a server admin does any of it, and the sensitive ones ask for a recent authentication', async () => {
        const ana = await active();
        const workspace = await newWorkspace([[ana.id, 'admin']]);
        const user = `/admin/users/${ana.id}`;
        const open: [string, string, unknown?][] = [
            ['GET', '/admin/users'],
            ['GET', '/admin/workspaces'],
            ['GET', `${user}/deactivation`],
            ['POST', '/admin/users', { name: 'X', email: newEmail() }],
            ['POST', `${user}/invitation`],
            ['DELETE', `${user}/invitation`],
        ];
        const sensitive: [string, string, unknown?][] = [
            ['PUT', `${user}/email`, { email: newEmail() }],
            ['POST', `${user}/recovery`],
            ['POST', `${user}/deactivate`],
            ['POST', `${user}/reactivate`],
            ['PUT', `${user}/server-admin`, { isAdmin: true }],
            ['POST', `/admin/workspaces/${workspace.id}/enter`],
        ];
        for (const [method, path, body] of [...open, ...sensitive]) {
            expect((await call('', method, path, body)).status, path).toBe(401);
            const refused = await call(ana.cookie, method, path, body);
            expect([refused.status, refused.body.error.code], path).toEqual([403, 'forbidden']);
        }
        clock += 11 * 60_000;
        for (const [method, path, body] of sensitive) {
            expect((await asRoot(method, path, body)).body.error.code, path).toBe('reauthentication-required');
        }
        for (const [method, path, body] of open) {
            expect((await asRoot(method, path, body)).body.error?.code, path).not.toBe('reauthentication-required');
        }
    });

    test('search and filter by state', async () => {
        const [name, other] = [`Zoe ${crypto.randomUUID()}`, await active('Other')];
        const { id } = await invite(newEmail('zoe'), name);
        expect((await find(name.toUpperCase())).map(u => u.id)).toEqual([id]);
        expect(await find(name, '&status=active')).toEqual([]);
        expect((await find(name, '&status=invited')).map(u => u.id)).toEqual([id]);
        expect((await find(other.email)).map(u => u.id)).toEqual([other.id]);
        expect((await asRoot('GET', '/admin/users?status=gone')).status).toBe(400);
        expect((await asRoot('GET', '/admin/users?page=999')).body.page).toBeGreaterThanOrEqual(1);
    });

    test('a link is never kept, logged or audited, only its hash is kept', async () => {
        const lines: string[] = [];
        const logger = createLogger({ service: 'api', level: 'debug', format: 'json', write: line => lines.push(line) });
        app = createApp(db, 'DEV', undefined, logger, { now: () => new Date(clock) });
        const invited = await invite();
        const ana = await active();
        const { token } = (await asRoot('POST', `/admin/users/${ana.id}/recovery`)).body.link;
        const tables = JSON.stringify([await db.query('SELECT * FROM user_links'), await db.query('SELECT * FROM audit_events')]);
        await recover(token);
        await accept(invited.token);
        expect(lines.length).toBeGreaterThan(5);
        const kept = lines.join('\n') + tables + JSON.stringify(await db.query('SELECT * FROM audit_events'));
        for (const secret of [token, invited.token]) {
            expect(kept).not.toContain(secret);
        }
        const audit = JSON.stringify(await db.query('SELECT * FROM audit_events'));
        expect(audit).not.toContain(new Bun.CryptoHasher('sha256').update(token).digest('hex'));
    });
});
