import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { makeSetupCode } from '#features/authentication/setup';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { cookieOf, postSetup } from '../helpers/signed-in';

setDefaultTimeout(90_000);

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

const file = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const root = (name: string) => ({ name, email: `${name}@example.com`, password: 'correct horse battery' });

describe.skipIf(!container)('the first server admin, on Postgres', () => {
    let db: Database;

    const open = async () => {
        const server = await openDatabase(container!.getConnectionUri());
        await server.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
        await server.close();
        return openDatabase(container!.getConnectionUri());
    };
    beforeEach(async () => {
        await db?.close();
        db = await open();
    });
    afterAll(async () => {
        await db?.close();
        await container?.stop();
    });

    const admins = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM users WHERE is_admin'))[0]!.n;

    test('one code used by many at once makes one', async () => {
        const app = createApp(db, 'DEV');
        const code = (await makeSetupCode(db, new Date()))!;
        const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => postSetup(app, { ...root(`root${i}`), code })));
        expect(answers.map(a => a.status).sort()).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
        expect(await admins()).toBe(1);

        const cookie = cookieOf(answers.find(a => a.status === 201)!);
        const audit = (await (await app.request('/admin/audit', { headers: { cookie } })).json()) as { items: { action: string }[] };
        expect(audit.items.map(e => e.action)).toEqual(['sign-in', 'setup', 'setup-code-created']);
    });

    test('a code made while another is being used makes no second one', async () => {
        const app = createApp(db, 'DEV');
        const code = (await makeSetupCode(db, new Date()))!;
        const [first, newer] = await Promise.all([postSetup(app, { ...root('first'), code }), makeSetupCode(db, new Date())]);
        const second = newer ? await postSetup(app, { ...root('second'), code: newer }) : null;
        expect([first.status, second?.status].filter(status => status === 201)).toHaveLength(1);
        expect(await admins()).toBe(1);
    });

    test('from the command to the editor: the code is in no log, and the server removes the old events', async () => {
        const probe = Bun.serve({ port: 0, fetch: () => new Response() });
        const port = probe.port!;
        await probe.stop(true);
        const editor = 'http://localhost:5999';
        const start = (path: string) =>
            Bun.spawn(['bun', file(path)], {
                cwd: tmpdir(),
                env: {
                    ...process.env,
                    DATABASE_URL: container!.getConnectionUri(),
                    ENVIRONMENT: 'PROD',
                    SEED_DEV: '',
                    LOCAL_REPO: '',
                    EDITOR_URL: editor,
                    SECRETS_KEYS: `v1:${Buffer.alloc(32, 9).toString('base64')}`,
                    AUDIT_RETENTION_DAYS: '30',
                    API_PORT: String(port),
                    LOG_LEVEL: 'debug',
                },
                stdout: 'pipe',
                stderr: 'pipe',
            });
        const command = async () => {
            const child = start('api/setup-code-cli.ts');
            const [out, err, exit] = await Promise.all([
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
                child.exited,
            ]);
            return { out, err, exit };
        };

        await db.query(`INSERT INTO audit_events (at, category, action, result, actor_kind)
                        VALUES (now() - interval '31 days', 'identity', 'sign-in', 'failure', 'unknown')`);
        const api = start('api/server.ts');
        const output = Promise.all([new Response(api.stdout).text(), new Response(api.stderr).text()]);
        let code: string;
        try {
            const up = () =>
                fetch(`http://localhost:${port}/health`).then(
                    r => r.ok,
                    () => false,
                );
            while (api.exitCode === null && !(await up())) {
                await Bun.sleep(100);
            }
            const made = await command();
            expect(made).toMatchObject({ exit: 0, err: '' });
            expect(made.out).toContain(`${editor}/setup`);
            code = /Setup code: (\S+)/.exec(made.out)![1]!;

            const post = (value: string) =>
                fetch(`http://localhost:${port}/auth/setup`, {
                    method: 'POST',
                    headers: { origin: editor, 'content-type': 'application/json' },
                    body: JSON.stringify({ ...root('root'), code: value }),
                });
            expect((await post('AAAA-AAAA')).status).toBe(403);
            const answer = await post(code);
            expect(answer.status).toBe(201);
            const again = await command();
            expect(again).toMatchObject({ exit: 1, out: '' });

            const audit = await fetch(`http://localhost:${port}/admin/audit`, { headers: { cookie: cookieOf(answer) } });
            const { items } = (await audit.json()) as { items: { action: string; result: string }[] };
            expect(items.map(e => `${e.action} ${e.result}`)).toEqual([
                'sign-in success',
                'setup success',
                'setup failure',
                'setup-code-created success',
            ]);
        } finally {
            api.kill();
            await api.exited;
        }
        const logs = (await output).join('\n');
        expect(logs).toContain('/auth/setup');
        expect(logs).not.toContain(code);
    });
});
