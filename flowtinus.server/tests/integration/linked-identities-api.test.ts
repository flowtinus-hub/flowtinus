import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { setPassword } from '#features/authentication/password';
import { makeSetupCode } from '#features/authentication/setup';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { fakeOidc, providerAt, type FakeOidc, type FakeSignIn } from '../helpers/fake-oidc';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const PASSWORD = 'correct horse battery';
const MINUTE = 60_000;
const UNKNOWN = '/login?refused=unknown-user';
const IN = '/login?';

type Claims = NonNullable<FakeSignIn['claims']>;
type Settings = Partial<OidcProvider>;

describe('identities linked and users provisioned', () => {
    let db: Database;
    let company: FakeOidc;
    let partner: FakeOidc;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let root: Browser;
    let count = 0;

    const provider = (id: string, fake: FakeOidc, settings: Settings = {}) => providerAt(fake.issuer, id, settings);
    const start = (password: boolean, ...providers: OidcProvider[]) => {
        app = createApp(db, 'DEV', undefined, undefined, {
            editorUrl: 'http://localhost',
            now: () => new Date(clock),
            signIn: { password, providers },
        });
    };
    const configure = (settings: Settings = {}, password = true) =>
        start(password, provider('company', company, settings), provider('partner', partner));

    const browser = () => new Browser(() => app);
    const newSub = () => `person-${++count}`;
    const newPerson = () => {
        const sub = newSub();
        return { sub, email: `${sub}@example.com` };
    };
    const newUser = async (name = 'Ana') => {
        const id = await insertUser(db, name);
        await setPassword(db, id, PASSWORD);
        return { id, email: `${id}@example.com` };
    };
    const byPassword = async (email: string) => {
        const from = browser();
        expect((await from.post('/auth/password', { email, password: PASSWORD })).status).toBe(200);
        return from;
    };
    const signedIn = async () => {
        const user = await newUser();
        return { ...user, from: await byPassword(user.email) };
    };
    const signIn = async (claims: Claims, from = browser(), method = 'company') => {
        const address = await from.startSignIn(method, { purpose: 'sign-in' });
        return from.comeBack((method === 'company' ? company : partner).signIn(address, { claims }));
    };
    const startFrom = async (from: Browser, kind: 'link' | 'reauthenticate', method = 'company', body?: unknown): Promise<string> => {
        const answer = await from.post(`/auth/oidc/${method}/${kind}`, body);
        expect(answer.status).toBe(200);
        return answer.body.url;
    };
    const link = async (from: Browser, claims: Claims, method = 'company') =>
        from.comeBack((method === 'company' ? company : partner).signIn(await startFrom(from, 'link', method), { claims }));
    const refusedLink = (reason: string) => `/provider-return?purpose=link&refused=${reason}`;
    const refusedConfirmation = (reason: string) => `/provider-return?purpose=reauthentication&refused=${reason}`;
    const LINKED = '/provider-return?purpose=link';
    const CONFIRMED = '/provider-return?purpose=reauthentication';

    const me = async (from: Browser) => (await from.get('/me')).body;
    const own = async (from: Browser) =>
        (await from.get('/auth/own-methods')).body as { password: boolean; identities: { id: string; method: string; name: string }[] };
    const linkedTo = async (from: Browser) => (await own(from)).identities.map(identity => identity.method);
    const newToken = async (from: Browser) => (await from.post('/tokens', { name: 'agent', scopes: ['flows:read'] })).status;
    const eventsOf = async (email: string) =>
        (await root.get(`/admin/audit?user=${encodeURIComponent(email)}`)).body.items as {
            action: string;
            result: string;
            details: Record<string, string>;
        }[];
    const userCount = async () => (await root.get('/admin/users')).body.total as number;
    const listed = async (email: string) => (await root.get(`/admin/users?search=${encodeURIComponent(email)}`)).body.items;
    const seconds = (at: number) => Math.floor(at / 1000);

    beforeAll(async () => {
        db = await openDatabase('memory://');
        [company, partner] = await Promise.all([fakeOidc(), fakeOidc()]);
    });
    afterAll(async () => {
        await Promise.all([db.close(), company.stop(), partner.stop()]);
    });
    beforeEach(async () => {
        clock = Date.now();
        await db.query('DELETE FROM sign_in_attempts');
        configure();
        const id = await insertUser(db, 'Root', true);
        await setPassword(db, id, PASSWORD);
        root = await byPassword(`${id}@example.com`);
    });

    describe('an identity nobody has, by the settings of its provider', () => {
        // the last four: the email of an active user or of nobody, proven or with email_verified left out
        test.each<[trust: boolean, link: boolean, provision: boolean, string, string, string, string]>([
            [false, false, false, 'refused', 'refused', 'refused', 'refused'],
            [true, false, false, 'refused', 'refused', 'refused', 'refused'],
            [false, true, false, 'linked', 'refused', 'refused', 'refused'],
            [true, true, false, 'linked', 'refused', 'linked', 'refused'],
            [false, false, true, 'refused', 'made', 'refused', 'refused'],
            [true, false, true, 'refused', 'made', 'refused', 'made'],
            [false, true, true, 'linked', 'made', 'refused', 'refused'],
            [true, true, true, 'linked', 'made', 'linked', 'made'],
        ])('trust %p, link %p, provision %p', async (trust, linkByEmail, provision, user, nobody, userUnsaid, nobodyUnsaid) => {
            configure({ trustEmailWhenUnverifiedClaimMissing: trust, linkByEmail, provision });
            const outcome = async (ofUser: boolean, claims: Claims) => {
                const existing = await newUser();
                const before = await userCount();
                const from = browser();
                const page = await signIn({ ...newPerson(), ...(ofUser && { email: existing.email }), ...claims }, from);
                const made = (await userCount()) - before;
                if (page !== IN) {
                    expect([made, (await from.get('/me')).status]).toEqual([0, 401]);
                    return 'refused';
                }
                expect((await me(from)).id === existing.id).toBe(made === 0);
                return made === 0 ? 'linked' : 'made';
            };
            const unsaid = { email_verified: undefined };
            expect([await outcome(true, {}), await outcome(false, {}), await outcome(true, unsaid), await outcome(false, unsaid)]).toEqual([
                user,
                nobody,
                userUnsaid,
                nobodyUnsaid,
            ]);
            for (const claims of [{ email_verified: false }, { email: undefined, email_verified: undefined }]) {
                expect(await outcome(true, claims)).toBe('refused');
                expect(await outcome(false, claims)).toBe('refused');
            }
        });

        test('are of one provider only', async () => {
            configure({ linkByEmail: true, provision: true });
            const { email } = await newUser();
            expect(await signIn({ sub: newSub(), email }, browser(), 'partner')).toBe(UNKNOWN);
            expect(await signIn(newPerson(), browser(), 'partner')).toBe(UNKNOWN);
        });
    });

    test('linked by email, whatever its case, it signs in from then on whatever its email, and is recorded', async () => {
        configure({ linkByEmail: true });
        const { id, email } = await newUser();
        const sub = newSub();
        expect(await signIn({ sub, email: email.toUpperCase() })).toBe(IN);
        expect((await eventsOf(email)).slice(0, 2)).toMatchObject([
            { action: 'sign-in', result: 'success' },
            { action: 'identity-linked', details: { method: 'company', by: 'email' } },
        ]);
        configure();
        const from = browser();
        expect(await signIn({ sub, email: 'other@example.com', email_verified: false }, from)).toBe(IN);
        expect(await me(from)).toMatchObject({ id, email });
    });

    describe('an email that is not for a stranger to use', () => {
        const both = { linkByEmail: true, provision: true };
        const refused = async (claims: Claims, reason: string, about: string) => {
            const before = await userCount();
            expect(await signIn({ sub: newSub(), ...claims })).toBe(UNKNOWN);
            expect(await userCount()).toBe(before);
            expect((await eventsOf(about))[0]).toMatchObject({ action: 'sign-in', result: 'failure', details: { refused: reason } });
        };

        test('of an invited user: the invitation is still what brings them in', async () => {
            configure(both);
            const { sub, email } = newPerson();
            const { body } = await root.post('/admin/users', { name: 'Ana', email });
            await refused({ email }, 'email-invited', email);
            const elsewhere = `at-company-${email}`;
            const path = `/admin/users/${body.id}/invitation/provider-email`;
            const changed = await root.send('PUT', path, { method: 'company', email: elsewhere });
            await refused({ email: elsewhere.toUpperCase() }, 'email-invited', email);
            expect((await listed(email))[0]).toMatchObject({ status: 'invited' });

            const from = browser();
            const address = await from.startSignIn('company', { purpose: 'invitation', token: changed.body.link.token });
            expect(await from.comeBack(company.signIn(address, { claims: { sub, email: elsewhere } }))).toBe('/');
            expect(await me(from)).toMatchObject({ id: body.id, name: 'Ana', email });
        });

        test('of a deactivated user, who stays deactivated', async () => {
            configure(both);
            const { id, email } = await newUser();
            await root.post(`/admin/users/${id}/deactivate`);
            await refused({ email }, 'email-deactivated', email);
            expect((await listed(email))[0]).toMatchObject({ status: 'deactivated' });
        });

        test('that a user had before', async () => {
            configure(both);
            const { id, email } = await newUser();
            const now = newPerson().email;
            expect((await root.send('PUT', `/admin/users/${id}/email`, { email: now })).status).toBe(200);
            await refused({ email: email.toUpperCase() }, 'email-of-user', now);
            const from = browser();
            expect(await signIn({ sub: newSub(), email: now }, from)).toBe(IN);
            expect(await me(from)).toMatchObject({ id });
        });
    });

    describe('a provisioned user', () => {
        test('has a name, an email, no workspace and no privilege, and is recorded', async () => {
            configure({ provision: true });
            const { sub, email } = newPerson();
            const from = browser();
            expect(await signIn({ sub, email, name: 'Ana Lima' }, from)).toBe(IN);
            expect(await me(from)).toMatchObject({ name: 'Ana Lima', email, isAdmin: false, workspaces: [] });
            expect((await from.get('/workspaces')).body.items).toEqual([]);
            expect((await from.get('/admin/users')).status).toBe(403);
            expect((await eventsOf(email)).map(e => [e.action, e.details])).toEqual([
                ['sign-in', { method: 'company' }],
                ['identity-linked', { method: 'company' }],
                ['user-provisioned', { method: 'company' }],
            ]);
        });

        test('is not made while the server is not set up: the same person then sets it up, and the next ones are', async () => {
            configure({ provision: true });
            await db.query('UPDATE server_setup SET done_at = NULL');
            const [first, second] = [newPerson(), newPerson()];
            const before = await userCount();
            expect(await signIn(first)).toBe(UNKNOWN);
            expect(await userCount()).toBe(before);
            const failures = (await root.get('/admin/audit?action=sign-in&result=failure')).body.items;
            expect(failures[0]).toMatchObject({
                actor: { kind: 'unknown' },
                details: { method: 'company', refused: 'setup-open', email: first.email },
            });

            const from = browser();
            const code = await makeSetupCode(db, new Date(clock));
            const address = await from.startSignIn('company', { purpose: 'setup', code, name: 'Ana', email: first.email });
            expect(await from.comeBack(company.signIn(address, { claims: first }))).toBe('/');
            expect(await me(from)).toMatchObject({ email: first.email, isAdmin: true });

            const next = browser();
            expect(await signIn(second, next)).toBe(IN);
            expect(await me(next)).toMatchObject({ email: second.email, isAdmin: false });
        });

        test('keeps the name and the email whatever the provider says later', async () => {
            configure({ provision: true, linkByEmail: true });
            const { sub, email } = newPerson();
            await signIn({ sub, email, name: 'Ana Lima' });
            const from = browser();
            expect(await signIn({ sub, email: newPerson().email, name: 'Another' }, from)).toBe(IN);
            expect(await me(from)).toMatchObject({ name: 'Ana Lima', email });
        });

        test.each<[string, unknown]>([
            ['missing', undefined],
            ['empty', '  '],
            ['with no letter', '...'],
            ['with a control character', 'Ana\u0007'],
            ['too long', 'a'.repeat(101)],
            ['not a text', { first: 'Ana' }],
        ])('with a name %s takes the one in the email', async (_, name) => {
            configure({ provision: true });
            const { sub, email } = newPerson();
            const from = browser();
            expect(await signIn({ sub, email, name }, from)).toBe(IN);
            expect((await me(from)).name).toBe(sub);
        });

        test('with nothing in the email to name them by takes the email', async () => {
            configure({ provision: true });
            const from = browser();
            expect(await signIn({ sub: newSub(), email: '_@example.com' }, from)).toBe(IN);
            expect((await me(from)).name).toBe('_@example.com');
        });

        test('is of a domain of the list, compared whole', async () => {
            configure({ provision: true, provisionDomains: ['example.com', 'example.org'] });
            const at = (domain: string) => signIn({ sub: newSub(), email: `${newSub()}@${domain}` });
            for (const domain of ['example.com', 'EXAMPLE.org']) {
                expect([domain, await at(domain)]).toEqual([domain, IN]);
            }
            for (const domain of ['sub.example.com', 'notexample.com', 'example.com.evil.net', 'example.com@evil.net', 'example.co']) {
                expect([domain, await at(domain)]).toEqual([domain, UNKNOWN]);
            }
        });

        test('of a list of domains: it does not hold back a link by email', async () => {
            configure({ provision: true, provisionDomains: ['example.org'], linkByEmail: true });
            const { email } = await newUser();
            expect(await signIn({ sub: newSub(), email })).toBe(IN);
        });
    });

    describe('linking from the profile', () => {
        test('links the identity to the user of the session, opens none, and it signs in', async () => {
            const { id, email, from } = await signedIn();
            const sub = newSub();
            const address = await startFrom(from, 'link');
            expect(new URL(address).searchParams.get('prompt')).toBe('login');
            expect(await from.comeBack(company.signIn(address, { claims: { sub, email: undefined } }))).toBe(LINKED);
            expect(await own(from)).toMatchObject({ password: true, identities: [{ method: 'company', name: 'COMPANY' }] });
            expect(JSON.stringify(await own(from))).not.toContain(sub);
            expect((await from.get('/auth/sessions')).body.items).toHaveLength(1);
            expect((await eventsOf(email))[0]).toMatchObject({
                action: 'identity-linked',
                result: 'success',
                details: { method: 'company' },
            });
            const other = browser();
            expect(await signIn({ sub }, other)).toBe(IN);
            expect(await me(other)).toMatchObject({ id });
            expect(await link(from, { sub })).toBe(LINKED);
            expect(await linkedTo(from)).toEqual(['company']);
        });

        test('goes back to the page it left, when it left one, and to no other address', async () => {
            const { from } = await signedIn();
            const address = await startFrom(from, 'link', 'company', { next: '/profile' });
            expect(await from.comeBack(company.signIn(address, { claims: { sub: newSub() } }))).toBe(
                '/provider-return?purpose=link&next=%2Fprofile',
            );
            expect((await from.post('/auth/oidc/company/link', { next: '//evil.example.com' })).status).toBe(400);
            expect((await from.post('/auth/oidc/other/link')).status).toBe(404);
        });

        test('needs a session and a recent authentication, when it starts and when it ends', async () => {
            expect((await browser().post('/auth/oidc/company/link')).status).toBe(401);
            const { email, from } = await signedIn();
            clock += 9 * MINUTE;
            const back = company.signIn(await startFrom(from, 'link'), { claims: { sub: newSub() } });
            clock += 2 * MINUTE;
            expect((await from.post('/auth/oidc/company/link')).body.error.code).toBe('reauthentication-required');
            expect(await from.comeBack(back)).toBe(refusedLink('not-recent'));
            expect(await linkedTo(from)).toEqual([]);
            expect((await eventsOf(email))[0]).toMatchObject({
                action: 'identity-linked',
                result: 'failure',
                details: { refused: 'not-recent' },
            });
        });

        test('refuses the identity of another user, who keeps it', async () => {
            const [ana, bia] = [await signedIn(), await signedIn()];
            const sub = newSub();
            await link(ana.from, { sub });
            expect(await link(bia.from, { sub })).toBe(refusedLink('identity-taken'));
            expect(await linkedTo(bia.from)).toEqual([]);
            const from = browser();
            await signIn({ sub }, from);
            expect(await me(from)).toMatchObject({ id: ana.id });
        });

        test('takes no return that another browser or another session started, nor one twice', async () => {
            const [attacker, victim] = [await signedIn(), await signedIn()];
            const sub = newSub();
            const back = company.signIn(await startFrom(attacker.from, 'link'), { claims: { sub } });
            const expired = '/provider-return?refused=expired';
            expect(await victim.from.comeBack(back)).toBe(expired);
            await startFrom(victim.from, 'link');
            expect(await victim.from.comeBack(back)).toBe(expired);

            // the browser's cookie of the sign-in too, but the session of someone else
            const session = [...victim.from.cookies].find(([name]) => name === '__Host-flowtinus')!;
            attacker.from.cookies.set(...session);
            expect(await attacker.from.comeBack(back)).toBe(refusedLink('session-changed'));
            expect(await attacker.from.comeBack(back)).toBe(expired);
            expect(await linkedTo(victim.from)).toEqual([]);
            expect(await signIn({ sub })).toBe(UNKNOWN);
        });

        test('is not finished by a session that ended, nor by the next one of the same user', async () => {
            const { email, from } = await signedIn();
            const started = async () => company.signIn(await startFrom(from, 'link'), { claims: { sub: newSub() } });
            const [first, second] = [await started(), await started()];
            await from.post('/auth/sign-out');
            expect(await from.comeBack(first)).toBe(refusedLink('session-changed'));
            await from.post('/auth/password', { email, password: PASSWORD });
            expect(await from.comeBack(second)).toBe(refusedLink('session-changed'));
            expect(await linkedTo(from)).toEqual([]);
        });

        test('a failure at the provider ends nothing', async () => {
            const { id, from } = await signedIn();
            const back = company.signIn(await startFrom(from, 'link'));
            back.searchParams.delete('code');
            back.searchParams.set('error', 'access_denied');
            expect(await from.comeBack(back)).toBe(refusedLink('cancelled'));
            expect(await me(from)).toMatchObject({ id });
        });
    });

    describe('unlinking', () => {
        const unlink = async (from: Browser, method: string) => {
            const identity = (await own(from)).identities.find(linked => linked.method === method)!;
            return from.send('DELETE', `/auth/identities/${identity.id}`);
        };

        test('ends the other sessions opened through its provider only, is recorded, and it signs in no more', async () => {
            const { email, from } = await signedIn();
            const [sub, partnerSub] = [newSub(), newSub()];
            await link(from, { sub });
            await link(from, { sub: partnerSub }, 'partner');
            const [there, elsewhere, password] = [browser(), browser(), await byPassword(email)];
            await signIn({ sub }, there);
            await signIn({ sub: partnerSub }, elsewhere, 'partner');
            expect(await unlink(from, 'company')).toMatchObject({ status: 200, body: { endedSessions: 1 } });
            const statuses = await Promise.all([from, there, elsewhere, password].map(async b => (await b.get('/me')).status));
            expect(statuses).toEqual([200, 401, 200, 200]);
            expect((await eventsOf(email)).slice(0, 2)).toMatchObject([
                { action: 'session-ended' },
                { action: 'identity-unlinked', details: { method: 'company' } },
            ]);
            expect(await signIn({ sub })).toBe(UNKNOWN);
        });

        test('from a session it opened keeps that session', async () => {
            const { from } = await signedIn();
            const sub = newSub();
            await link(from, { sub });
            await signIn({ sub }, from);
            expect((await unlink(from, 'company')).status).toBe(200);
            expect((await from.get('/me')).status).toBe(200);
        });

        test('needs a recent authentication, and an identity of the user', async () => {
            const [ana, bia] = [await signedIn(), await signedIn()];
            await link(ana.from, { sub: newSub() });
            const [identity] = (await own(ana.from)).identities;
            expect((await bia.from.send('DELETE', `/auth/identities/${identity!.id}`)).status).toBe(404);
            expect((await bia.from.send('DELETE', '/auth/identities/none')).status).toBe(400);
            clock += 11 * MINUTE;
            expect((await unlink(ana.from, 'company')).body.error.code).toBe('reauthentication-required');
            expect(await linkedTo(ana.from)).toEqual(['company']);
        });

        test('never takes the last method this server has: one it does not have now does not count', async () => {
            const { from } = await signedIn();
            const sub = newSub();
            await link(from, { sub });
            await link(from, { sub: newSub() }, 'partner');
            configure({}, false);
            await signIn({ sub }, from);

            start(false, provider('company', company));
            expect(await own(from)).toMatchObject({ password: false, identities: [{ method: 'company' }] });
            expect(await unlink(from, 'company')).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } });
            configure({}, false);
            expect((await unlink(from, 'company')).status).toBe(200);
            expect((await unlink(from, 'partner')).status).toBe(409);
            configure();
            expect((await unlink(from, 'partner')).status).toBe(200);
        });

        test('follows the issuer, not the id: a provider renamed still counts, one that is now another server does not', async () => {
            const { from } = await signedIn();
            const sub = newSub();
            await link(from, { sub });
            start(true, provider('renamed', company));
            expect(await linkedTo(from)).toEqual(['renamed']);
            start(true, provider('company', partner));
            expect(await linkedTo(from)).toEqual([]);
        });
    });

    describe('a reauthentication through a provider', () => {
        const linkedPerson = async () => {
            const person = await signedIn();
            const sub = newSub();
            await link(person.from, { sub });
            clock += 11 * MINUTE;
            expect(await newToken(person.from)).toBe(403);
            return { ...person, sub };
        };
        const confirm = async (from: Browser, claims: Claims) =>
            from.comeBack(company.signIn(await startFrom(from, 'reauthenticate'), { claims }));

        test('asks for a new sign-in, and marks that session only', async () => {
            const { id, sub, from } = await linkedPerson();
            const other = browser();
            await signIn({ sub, auth_time: seconds(clock - 60 * MINUTE) }, other);
            const address = await startFrom(from, 'reauthenticate');
            expect(Object.fromEntries(new URL(address).searchParams)).toMatchObject({ prompt: 'login', max_age: '0' });
            const sessions = async () => (await db.query('SELECT 1 FROM sessions WHERE user_id = $1', [id])).length;
            const before = await sessions();
            const back = company.signIn(address, { claims: { sub, auth_time: seconds(clock) } });
            expect(await from.comeBack(back)).toBe(CONFIRMED);
            expect([await newToken(from), await newToken(other)]).toEqual([201, 403]);
            expect(await sessions()).toBe(before);
            expect((await from.get('/auth/sessions')).body.items[0]).toMatchObject({ current: true, method: 'password' });
            clock += 11 * MINUTE;
            expect(await newToken(from)).toBe(403);
        });

        test('counts from when the person authenticated, not from the return', async () => {
            const { sub, from } = await linkedPerson();
            const address = await startFrom(from, 'reauthenticate');
            const at = clock + MINUTE;
            clock += 9 * MINUTE;
            expect(await from.comeBack(company.signIn(address, { claims: { sub, auth_time: seconds(at) } }))).toBe(CONFIRMED);
            expect(await newToken(from)).toBe(201);
            clock += 3 * MINUTE;
            expect(await newToken(from)).toBe(403);
        });

        test.each<[string, number | undefined, string | null]>([
            ['25 seconds before it started, as another clock may say', -25, null],
            ['25 seconds from now, as another clock may say', 25, null],
            ['a minute before it started', -60, 'authentication-not-new'],
            ['a minute from now', 60, 'authentication-not-new'],
            ['at a time the provider does not say', undefined, 'authentication-time-missing'],
        ])('with a person who authenticated %s', async (_, offset, refused) => {
            const { id, sub, from } = await linkedPerson();
            const auth_time = offset === undefined ? undefined : seconds(clock) + offset;
            expect(await confirm(from, { sub, auth_time })).toBe(refused ? refusedConfirmation(refused) : CONFIRMED);
            expect(await newToken(from)).toBe(refused ? 403 : 201);
            expect(await me(from)).toMatchObject({ id });
            expect((await from.post('/auth/reauthenticate', { password: PASSWORD })).status).toBe(200);
            expect(await newToken(from)).toBe(201);
        });

        test('refuses the identity of another user and one nobody has, whatever the settings', async () => {
            const [ana, bia] = [await linkedPerson(), await linkedPerson()];
            configure({ linkByEmail: true, provision: true });
            for (const claims of [{ sub: bia.sub }, { sub: newSub(), email: ana.email }, newPerson()]) {
                expect(await confirm(ana.from, { ...claims, auth_time: seconds(clock) })).toBe(refusedConfirmation('another-identity'));
            }
            expect(await me(ana.from)).toMatchObject({ id: ana.id });
            expect([await newToken(ana.from), await newToken(bia.from)]).toEqual([403, 403]);
            expect(await linkedTo(ana.from)).toEqual(['company']);
        });

        test('is finished only by the session that started it', async () => {
            const [ana, bia] = [await linkedPerson(), await linkedPerson()];
            const back = company.signIn(await startFrom(ana.from, 'reauthenticate'), {
                claims: { sub: ana.sub, auth_time: seconds(clock) },
            });
            expect(await bia.from.comeBack(back)).toBe('/provider-return?refused=expired');
            ana.from.cookies.set('__Host-flowtinus', bia.from.cookies.get('__Host-flowtinus')!);
            expect(await ana.from.comeBack(back)).toBe(refusedConfirmation('session-changed'));
            expect(await newToken(bia.from)).toBe(403);
            expect((await browser().post('/auth/oidc/company/reauthenticate')).status).toBe(401);
        });

        test('failed, abandoned or late ends nothing', async () => {
            const { id, sub, from } = await linkedPerson();
            await startFrom(from, 'reauthenticate');
            const late = company.signIn(await startFrom(from, 'reauthenticate'), { claims: { sub, auth_time: seconds(clock) } });
            const wrong = company.signIn(await startFrom(from, 'reauthenticate'), { claims: { sub }, signature: 'wrong' });
            expect(await from.comeBack(wrong)).toBe(refusedConfirmation('failed'));
            clock += 10 * MINUTE;
            expect(await from.comeBack(late)).toBe('/provider-return?refused=expired');
            expect(await me(from)).toMatchObject({ id });
            expect(await newToken(from)).toBe(403);
        });
    });
});
