import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';
import { endSessionsOfRemovedMethods } from '#features/authentication/session';
import { makeSetupCode } from '#features/authentication/setup';
import { SESSION_LIMITS } from '#shared/config/session-limits';
import { PASSWORD_ONLY, type OidcProvider } from '#shared/config/sign-in-methods';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { CLIENT, fakeOidc, type FakeOidc } from '../helpers/fake-oidc';

setDefaultTimeout(180_000);

const EDITOR = 'http://localhost:5180';
const REALM = fileURLToPath(new URL('../../../keycloak/flowtinus-realm.json', import.meta.url));
const FIRST = { name: 'First', email: 'first@example.com' };

// at once: Keycloak takes several times as long as Postgres to start
const [keycloak, postgres] = await Promise.all([
    new GenericContainer('quay.io/keycloak/keycloak:26.8.4')
        .withCommand(['start-dev', '--import-realm'])
        .withEnvironment({ FLOWTINUS_EDITOR_URL: EDITOR, JAVA_OPTS_APPEND: '-XX:TieredStopAtLevel=1' })
        .withCopyFilesToContainer([{ source: REALM, target: '/opt/keycloak/data/import/flowtinus-realm.json' }])
        .withExposedPorts(8080)
        .withWaitStrategy(Wait.forHttp('/realms/flowtinus', 8080))
        .withStartupTimeout(150_000)
        .start()
        .catch(() => null),
    new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null),
]);

afterAll(() => Promise.all([keycloak?.stop(), postgres?.stop()]));

const provider = (issuer: string, more: Partial<OidcProvider> = {}): OidcProvider => ({
    id: 'keycloak',
    name: 'Keycloak',
    issuer,
    ...CLIENT,
    trustEmailWhenUnverifiedClaimMissing: false,
    linkByEmail: false,
    provision: false,
    ...more,
});

describe.skipIf(!keycloak)('signing in through a real Keycloak, with the realm of development', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;

    beforeAll(async () => {
        db = await openDatabase('memory://');
        const issuer = `http://localhost:${keycloak!.getMappedPort(8080)}/realms/flowtinus`;
        const signIn = { password: false, providers: [provider(issuer, { clientSecret: 'flowtinus-dev-client' })] };
        app = createApp(db, 'DEV', undefined, undefined, { editorUrl: EDITOR, signIn });
    });
    afterAll(() => db?.close());

    const browser = () => new Browser(() => app, EDITOR);

    async function signInThere(address: string, username: string, password: string): Promise<URL> {
        const page = await fetch(address);
        const action = /<form[^>]+action="([^"]+)"/.exec(await page.text())![1]!.replaceAll('&amp;', '&');
        const cookie = page.headers.getSetCookie().map(value => value.split(';')[0]);
        const answer = await fetch(action, {
            method: 'POST',
            redirect: 'manual',
            headers: { cookie: cookie.join('; '), 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ username, password }),
        });
        return new URL(answer.headers.get('location')!);
    }

    test('sets the server up, signs in again, accepts an invitation, reauthenticates and refuses an email not verified', async () => {
        const as = async (from: Browser, username: string, password: string, body: Record<string, unknown>) =>
            from.comeBack(await signInThere(await from.startSignIn('keycloak', body), username, password));
        const code = (await makeSetupCode(db, new Date()))!;
        const root = browser();
        expect(await as(root, 'dev', 'flowtinus-dev-admin', { purpose: 'setup', code, ...FIRST })).toBe('/');
        expect((await root.get('/me')).body).toMatchObject({ ...FIRST, isAdmin: true });
        const [identity] = await db.query('SELECT subject FROM external_identities');
        expect(identity).toEqual({ subject: '00000000-0000-4000-9000-000000000001' });

        const again = browser();
        expect(await as(again, 'dev', 'flowtinus-dev-admin', { purpose: 'sign-in', next: '/runs' })).toBe('/login?next=%2Fruns');
        expect((await again.get('/me')).body).toMatchObject(FIRST);

        const invite = async (email: string) => (await again.post('/admin/users', { name: 'Someone', email })).body.link.token as string;
        const editor = browser();
        const invitation = { purpose: 'invitation', token: await invite('editor@example.com') };
        expect(await as(editor, 'editor', 'flowtinus-dev-editor', invitation)).toBe('/');
        expect((await editor.get('/me')).body).toMatchObject({ email: 'editor@example.com' });
        const newToken = async () => (await editor.post('/tokens', { name: 'agent', scopes: ['flows:read'] })).status;
        expect(await newToken()).toBe(201);

        const stale = () => db.query("UPDATE sessions SET authenticated_at = now() - interval '11 minutes'");
        const confirm = async (username: string, password: string) => {
            const { body } = await editor.post('/auth/oidc/keycloak/reauthenticate');
            return editor.comeBack(await signInThere(body.url, username, password));
        };
        await stale();
        expect(await newToken()).toBe(403);
        expect(await confirm('dev', 'flowtinus-dev-admin')).toBe('/provider-return?purpose=reauthentication&refused=another-identity');
        expect(await newToken()).toBe(403);
        expect(await confirm('editor', 'flowtinus-dev-editor')).toBe('/provider-return?purpose=reauthentication');
        expect(await newToken()).toBe(201);
        await again.comeBack(await signInThere(await again.startSignIn('keycloak', { purpose: 'sign-in' }), 'dev', 'flowtinus-dev-admin'));

        const unverified = { purpose: 'invitation', token: await invite('unverified@example.com') };
        expect(await as(browser(), 'unverified', 'flowtinus-dev-unverified', unverified)).toBe('/invite?refused=email-unverified');
    });
});

describe.skipIf(!postgres)('identities at once, on Postgres', () => {
    let db: Database;
    let fake: FakeOidc;
    let app: ReturnType<typeof createApp>;

    beforeAll(async () => {
        [db, fake] = await Promise.all([openDatabase(postgres!.getConnectionUri()), fakeOidc()]);
        app = createApp(db, 'DEV', undefined, undefined, {
            editorUrl: EDITOR,
            signIn: { password: true, providers: [provider(fake.issuer)] },
        });
    });
    afterAll(() => Promise.all([db?.close(), fake?.stop()]));

    const browser = () => new Browser(() => app, EDITOR);
    const ready = async (from: Browser, body: Record<string, unknown>, claims: Record<string, unknown>) =>
        fake.signIn(await from.startSignIn('keycloak', body), { claims });
    const count = async (sql: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`))[0]!.n;

    test('one server admin, one user per identity, one use of an invitation, one end of each session', async () => {
        const code = (await makeSetupCode(db, new Date()))!;
        const setups = await Promise.all(
            Array.from({ length: 6 }, async (_, i) => {
                const from = browser();
                const back = await ready(
                    from,
                    { purpose: 'setup', code, name: 'First', email: `first${i}@example.com` },
                    { sub: `first${i}` },
                );
                return { from, back };
            }),
        );
        const made = await Promise.all(setups.map(async ({ from, back }) => ({ from, page: await from.comeBack(back) })));
        expect(made.filter(({ page }) => page === '/')).toHaveLength(1);
        expect(await count('users WHERE is_admin')).toBe(1);
        expect(await count('external_identities')).toBe(1);
        const root = made.find(({ page }) => page === '/')!.from;

        const invite = async (email: string) =>
            (await root.post('/admin/users', { name: 'Someone', email })).body as { id: string; link: { token: string } };
        for (let round = 0; round < 5; round++) {
            const emails = Array.from({ length: 4 }, (_, i) => `person${round}-${i}@example.com`);
            const returns = [];
            for (const email of emails) {
                const from = browser();
                const { link } = await invite(email);
                const back = await ready(from, { purpose: 'invitation', token: link.token }, { sub: `shared${round}`, email });
                returns.push(() => from.comeBack(back));
            }
            const pages = await Promise.all(returns.map(back => back()));
            expect(pages.sort()).toEqual(['/', ...Array<string>(3).fill('/invite?refused=identity-taken')]);

            const email = `once${round}@example.com`;
            const { link } = await invite(email);
            const uses = await Promise.all(
                [1, 2, 3].map(async i => {
                    const from = browser();
                    const back = await ready(from, { purpose: 'invitation', token: link.token }, { sub: `once${round}-${i}`, email });
                    return () => from.comeBack(back);
                }),
            );
            const used = await Promise.all(uses.map(back => back()));
            expect(used.sort()).toEqual(['/', ...Array<string>(2).fill('/invite?refused=link-void')]);
            expect(await count(`external_identities WHERE subject LIKE 'once${round}-%'`)).toBe(1);
        }

        const from = browser();
        const back = await ready(from, { purpose: 'sign-in' }, { sub: 'shared0' });
        const twice = await Promise.all([from.comeBack(back), from.comeBack(back)]);
        expect(twice.sort()).toEqual(['/login?', '/login?refused=expired']);

        const open = await count("sessions WHERE method = 'keycloak'");
        expect(open).toBeGreaterThan(5);
        const recorded = await count("audit_events WHERE action = 'session-ended'");
        const ended = await Promise.all(
            Array.from({ length: 4 }, () => endSessionsOfRemovedMethods(db, PASSWORD_ONLY, SESSION_LIMITS, new Date())),
        );
        expect(ended.reduce((sum, n) => sum + n)).toBe(open);
        expect(await count('sessions')).toBe(0);
        expect((await count("audit_events WHERE action = 'session-ended'")) - recorded).toBe(open);
    });
});
