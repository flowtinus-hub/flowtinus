import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { CLIENT, fakeOidc, type FakeOidc } from '../helpers/fake-oidc';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(90_000);

const PASSWORD = 'correct horse battery';
const ROUNDS = 8;
const AT_ONCE = 5;

const container: StartedPostgreSqlContainer | null = await new PostgreSqlContainer('postgres:17.6-alpine').start().catch(() => null);

describe.skipIf(!container)('identities linked and users provisioned at once, on Postgres', () => {
    let db: Database;
    let fake: FakeOidc;
    let app: ReturnType<typeof createApp>;
    let count = 0;

    const browser = () => new Browser(() => app);
    const configure = (password: boolean, linkByEmail = true) => {
        const provider = { id: 'company', name: 'Company', issuer: '', ...CLIENT, trustEmailWhenUnverifiedClaimMissing: false };
        const providers = [{ ...provider, issuer: fake.issuer, linkByEmail, provision: true }];
        app = createApp(db, 'DEV', undefined, undefined, { editorUrl: 'http://localhost', signIn: { password, providers } });
    };
    const times = <T>(work: (i: number) => Promise<T>) => Promise.all(Array.from({ length: AT_ONCE }, (_, i) => work(i)));
    const together = <T>(ready: (() => Promise<T>)[]) => Promise.all(ready.map(go => go()));
    const readyToSignIn = async (claims: Record<string, unknown>) => {
        const from = browser();
        const back = fake.signIn(await from.startSignIn('company', { purpose: 'sign-in' }), { claims });
        return async () => ({ from, page: await from.comeBack(back) });
    };
    const idOf = async (from: Browser) => (await from.get('/me')).body.id as string;
    const person = async (isAdmin = false) => {
        const id = await insertUser(db, 'Ana', isAdmin);
        await setPassword(db, id, PASSWORD);
        const from = browser();
        expect((await from.post('/auth/password', { email: `${id}@example.com`, password: PASSWORD })).status).toBe(200);
        return { id, email: `${id}@example.com`, from };
    };
    const readyToLink = async (from: Browser, sub: string) => {
        const { body } = await from.post('/auth/oidc/company/link');
        const back = fake.signIn(body.url, { claims: { sub } });
        return () => from.comeBack(back);
    };
    const usersWith = async (sub: string) =>
        db.query<{ user_id: string }>('SELECT user_id FROM external_identities WHERE subject = $1', [sub]);

    beforeAll(async () => {
        [db, fake] = await Promise.all([openDatabase(container!.getConnectionUri()), fakeOidc()]);
        await db.query('UPDATE server_setup SET done_at = now()');
        configure(true);
    });
    afterAll(async () => {
        await Promise.all([db?.close(), fake?.stop()]);
        await container?.stop();
    });

    test.each([true, false])(
        'first sign-ins of one identity make one user, and each opens a session (linking by email: %p)',
        async linkByEmail => {
            configure(true, linkByEmail);
            for (let round = 0; round < ROUNDS; round++) {
                const sub = `one-${++count}`;
                const answers = await together(await times(() => readyToSignIn({ sub, email: `${sub}@example.com` })));
                expect(answers.map(({ page }) => page)).toEqual(Array(AT_ONCE).fill('/login?'));
                expect(new Set(await Promise.all(answers.map(({ from }) => idOf(from)))).size).toBe(1);
                expect(await db.query('SELECT 1 FROM users WHERE email = $1', [`${sub}@example.com`])).toHaveLength(1);
                const recorded = "SELECT 1 FROM audit_events WHERE action = 'user-provisioned' AND target_id = $1";
                expect(await db.query(recorded, [(await usersWith(sub))[0]!.user_id])).toHaveLength(1);
            }
            configure(true);
        },
    );

    test('first sign-ins of people whose handles would be the same make a user each', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const name = `same${++count}`;
            const answers = await together(await times(i => readyToSignIn({ sub: `${name}-${i}`, email: `${name}@d${i}.example.com` })));
            expect(answers.map(({ page }) => page)).toEqual(Array(AT_ONCE).fill('/login?'));
            expect(new Set(await Promise.all(answers.map(({ from }) => idOf(from)))).size).toBe(AT_ONCE);
        }
    });

    test('identities with one email make one user, and the others are linked to it', async () => {
        const email = `shared-${++count}@example.com`;
        const answers = await together(await times(i => readyToSignIn({ sub: `${email}-${i}`, email })));
        expect(answers.map(({ page }) => page)).toEqual(Array(AT_ONCE).fill('/login?'));
        expect(new Set(await Promise.all(answers.map(({ from }) => idOf(from)))).size).toBe(1);
    });

    test('one identity linked by several users is of one', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const sub = `wanted-${++count}`;
            const people = await times(() => person());
            const pages = await together(await Promise.all(people.map(({ from }) => readyToLink(from, sub))));
            expect(pages.filter(page => page === '/provider-return?purpose=link')).toHaveLength(1);
            expect(pages.filter(page => page === '/provider-return?purpose=link&refused=identity-taken')).toHaveLength(AT_ONCE - 1);
            expect(await usersWith(sub)).toEqual([{ user_id: people[pages.indexOf('/provider-return?purpose=link')]!.id }]);
        }
    });

    test('an email provisioned while it is invited is of one of the two', async () => {
        const root = await person(true);
        for (let round = 0; round < ROUNDS; round++) {
            const sub = `raced-${++count}`;
            const email = `${sub}@example.com`;
            const signIn = await readyToSignIn({ sub, email });
            const [{ page }, invited] = await Promise.all([signIn(), root.from.post('/admin/users', { name: 'Ana', email })]);
            expect([page, invited.status]).toBeOneOf([
                ['/login?', 409],
                ['/login?refused=unknown-user', 201],
            ]);
        }
    });

    test('two identities unlinked at once: one is left, and no session of the other', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const { id, from } = await person();
            for (const sub of [`a-${++count}`, `b-${count}`]) {
                expect(await (await readyToLink(from, sub))()).toBe('/provider-return?purpose=link');
            }
            // with no password on the server, the two are all they have
            configure(false);
            const inside = await (await readyToSignIn({ sub: `a-${count}` }))();
            const { identities } = (await inside.from.get('/auth/own-methods')).body;
            expect(identities).toHaveLength(2);
            const answers = await together(
                identities.map((identity: { id: string }) => () => inside.from.send('DELETE', `/auth/identities/${identity.id}`)),
            );
            expect((answers as { status: number }[]).map(({ status }) => status).toSorted()).toEqual([200, 409]);
            expect(await db.query('SELECT 1 FROM external_identities WHERE user_id = $1', [id])).toHaveLength(1);
            configure(true);
        }
    });

    test('an identity unlinked while it signs in leaves no session behind', async () => {
        for (let round = 0; round < ROUNDS; round++) {
            const { id, from } = await person();
            const sub = `gone-${++count}`;
            await (
                await readyToLink(from, sub)
            )();
            const [identity] = (await from.get('/auth/own-methods')).body.identities;
            const signIns = await times(() => readyToSignIn({ sub, email: undefined }));
            await Promise.all([together(signIns), from.send('DELETE', `/auth/identities/${identity.id}`)]);
            expect(await db.query("SELECT 1 FROM sessions WHERE user_id = $1 AND method = 'company'", [id])).toEqual([]);
        }
    });
});
