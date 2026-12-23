import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { makeEmergencyLink } from '#features/authentication/emergency-recovery';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(90_000);

const PASSWORD = 'correct horse battery';
const ROUNDS = 8;
const AT_ONCE = 5;
const EDITOR = 'http://localhost:5999';

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

const file = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

describe.skipIf(!container)('the emergency recovery, on Postgres', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;

    const browser = () => new Browser(() => app);
    const person = async (isAdmin = false) => {
        const id = await insertUser(db, 'Ana', isAdmin);
        return { id, email: `${id}@example.com` };
    };
    const linkFor = async (email: string) => {
        const made = await makeEmergencyLink(db, email, new Date());
        return 'token' in made ? made.token : '';
    };
    const recorded = async (action: string, id: string) =>
        (await db.query('SELECT 1 FROM audit_events WHERE action = $1 AND target_id = $2', [action, id])).length;

    const start = (path: string, env: Record<string, string> = {}, ...args: string[]) =>
        Bun.spawn(['bun', file(path), ...args], {
            cwd: tmpdir(),
            env: {
                ...process.env,
                DATABASE_URL: container!.getConnectionUri(),
                ENVIRONMENT: 'PROD',
                SEED_DEV: '',
                LOCAL_REPO: '',
                PASSWORD_SIGN_IN: '',
                OIDC_PROVIDERS: '',
                EDITOR_URL: EDITOR,
                SECRETS_KEYS: `v1:${Buffer.alloc(32, 9).toString('base64')}`,
                LOG_LEVEL: 'debug',
                ...env,
            },
            stdout: 'pipe',
            stderr: 'pipe',
        });
    const command = async (args: string[], env?: Record<string, string>) => {
        const child = start('api/emergency-recovery-cli.ts', env, ...args);
        const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        return { out, err, exit };
    };
    /** what a server logs from its start until `work` is done */
    const logOf = async (work: (url: string) => Promise<void> = async () => {}, env?: Record<string, string>) => {
        const probe = Bun.serve({ port: 0, fetch: () => new Response() });
        const port = probe.port!;
        await probe.stop(true);
        const api = start('api/server.ts', { ...env, API_PORT: String(port) });
        const output = Promise.all([new Response(api.stdout).text(), new Response(api.stderr).text()]);
        try {
            const url = `http://localhost:${port}`;
            const up = () =>
                fetch(`${url}/health`).then(
                    r => r.ok,
                    () => false,
                );
            while (api.exitCode === null && !(await up())) {
                await Bun.sleep(100);
            }
            expect(api.exitCode).toBeNull();
            await work(url);
        } finally {
            api.kill();
            await api.exited;
        }
        return (await output).join('\n');
    };

    beforeAll(async () => {
        db = await openDatabase(container!.getConnectionUri());
        app = createApp(db, 'DEV');
    });
    afterAll(async () => {
        await db?.close();
        await container?.stop();
    });
    beforeEach(() => db.exec('UPDATE users SET is_admin = false; UPDATE server_setup SET done_at = now()'));

    test('one link used by many at once opens one session', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const { id, email } = await person();
            const token = await linkFor(email);
            const browsers = Array.from({ length: AT_ONCE }, browser);
            const answers = await Promise.all(browsers.map(from => from.post('/auth/emergency', { token })));
            expect(answers.map(a => a.status).toSorted()).toEqual([200, 404, 404, 404, 404]);
            const sessions = await Promise.all(browsers.map(async from => (await from.get('/auth/emergency/session')).status));
            expect(sessions).toEqual(answers.map(a => (a.status === 200 ? 200 : 404)));
            expect(await recorded('emergency-recovery-used', id)).toBe(1);
        }
    });

    test('a link used while a new one is made: one of the two is good, never both', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const [ana, bia] = [await person(), await person()];
            const token = await linkFor(ana.email);
            const from = browser();
            const [, newer] = await Promise.all([from.post('/auth/emergency', { token }), linkFor(bia.email)]);
            expect((await from.get('/auth/emergency/session')).status).toBe(404);
            expect((await browser().post('/auth/emergency', { token: newer })).status).toBe(200);
        }
    });

    test('its actions at once, with the session ending, leave the user recovered or as they were', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const { id, email } = await person();
            await db.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [id]);
            const from = browser();
            await from.post('/auth/emergency', { token: await linkFor(email) });
            const cookies = new Map(from.cookies);
            const same = () => {
                const tab = browser();
                cookies.forEach((value, name) => tab.cookies.set(name, value));
                return tab;
            };
            const [recovered, again, named, ended] = await Promise.all([
                same().post('/auth/emergency/session/password', { password: PASSWORD }),
                same().post('/auth/emergency/session/password', { password: PASSWORD }),
                same().post('/auth/emergency/session/server-admin'),
                same().send('DELETE', '/auth/emergency/session'),
            ]);
            expect(ended!.status).toBeOneOf([200, 404]);
            expect(named!.status).toBeOneOf([200, 404, 409]);
            const [user] = await db.query('SELECT status, is_admin FROM users WHERE id = $1', [id]);
            const isRecovered = [recovered!.status, again!.status].includes(200);
            expect(user).toEqual({ status: isRecovered ? 'active' : 'deactivated', is_admin: named!.status === 200 });
            expect(await recorded('user-reactivated', id)).toBe(isRecovered ? 1 : 0);
        }
    });

    test('from the command to the session: the link is in no log', async () => {
        const { id, email } = await person(true);
        let token = '';
        const log = await logOf(async url => {
            const made = await command([` ${email.toUpperCase()} `]);
            expect(made).toMatchObject({ exit: 0, err: '' });
            expect(made.out).not.toContain('has a way to sign in');
            token = new RegExp(`^Emergency link: ${EDITOR}/emergency#(\\S+)$`, 'm').exec(made.out)![1]!;
            const answer = await fetch(`${url}/auth/emergency`, {
                method: 'POST',
                headers: { origin: EDITOR, 'content-type': 'application/json' },
                body: JSON.stringify({ token }),
            });
            expect(answer.status).toBe(200);
        });
        expect(log).toContain('bun run emergency-recovery');
        expect(log).toContain('/auth/emergency');
        expect(log).not.toContain(token);
        expect(log).not.toContain(email);
        expect(await recorded('emergency-recovery-created', id)).toBe(1);
    });

    test('the command says when it makes no link, and when one may not be needed', async () => {
        const [admin, invited] = [await person(true), await person()];
        await setPassword(db, admin.id, PASSWORD);
        await db.query("UPDATE users SET status = 'invited', activated_at = NULL WHERE id = $1", [invited.id]);
        const [made, nobody, never, none, two, local] = await Promise.all([
            command([admin.email]),
            command(['nobody@example.com']),
            command([invited.email]),
            command([]),
            command([admin.email, invited.email]),
            command([admin.email], { LOCAL_REPO: file('..') }),
        ]);
        expect(made).toMatchObject({ exit: 0, out: expect.stringContaining('has a way to sign in') });
        for (const [refused, reason] of [
            [nobody, 'No user of this server has this email'],
            [never, 'never signed in'],
            [none, 'Say the email'],
            [two, 'Say the email'],
            [local, 'local server'],
        ] as const) {
            expect(refused).toMatchObject({ exit: 1, out: '', err: expect.stringContaining(reason) });
        }
        await db.query('UPDATE server_setup SET done_at = NULL');
        expect(await command([admin.email])).toMatchObject({ exit: 1, out: '', err: expect.stringContaining('setup-code') });
    });

    test('the server points to the command only when no server admin can sign in to it as it is configured', async () => {
        const { id } = await person(true);
        await setPassword(db, id, PASSWORD);
        const providers = JSON.stringify([{ id: 'down', name: 'Down', issuer: 'http://localhost:1', clientId: 'flowtinus' }]);
        const [byPassword, byProvider] = await Promise.all([
            logOf(),
            logOf(undefined, { PASSWORD_SIGN_IN: 'false', OIDC_PROVIDERS: providers }),
        ]);
        expect(byPassword).not.toContain('emergency-recovery');
        expect(byProvider).toContain('bun run emergency-recovery');
        await db.query('UPDATE server_setup SET done_at = NULL');
        await db.query('UPDATE users SET is_admin = false');
        expect(await logOf()).not.toContain('emergency-recovery');
    });
});
