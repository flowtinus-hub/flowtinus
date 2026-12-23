import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { hasPassword, setPassword } from '#features/authentication/password';
import { endSessionsOfRemovedMethods } from '#features/authentication/session';
import { makeSetupCode } from '#features/authentication/setup';
import { SESSION_LIMITS } from '#shared/config/session-limits';
import type { OidcProvider, SignInMethods } from '#shared/config/sign-in-methods';
import { openDatabase, type Database } from '#shared/database/database';
import { createLogger } from '#shared/logging/logger';
import { createApp } from '../../api/app';
import { Browser } from '../helpers/browser';
import { CLIENT, fakeOidc, type FakeOidc, type FakeSignIn } from '../helpers/fake-oidc';
import { insertUser } from '../helpers/workspaces';

setDefaultTimeout(30_000);

const PASSWORD = 'correct horse battery';
const MINUTE = 60_000;

describe('signing in through an identity provider', () => {
    let db: Database;
    let company: FakeOidc;
    let partner: FakeOidc;
    let app: ReturnType<typeof createApp>;
    let clock: number;
    let root: Browser;
    let rootId: string;
    let lines: string[];
    let count = 0;

    const provider = (id: string, fake: FakeOidc, more: Partial<OidcProvider> = {}): OidcProvider => ({
        id,
        name: id.toUpperCase(),
        issuer: fake.issuer,
        ...CLIENT,
        trustEmailWhenUnverifiedClaimMissing: false,
        linkByEmail: false,
        provision: false,
        ...more,
    });
    const configure = (signIn: Partial<SignInMethods> = {}) => {
        const methods = { password: true, providers: [provider('company', company), provider('partner', partner)], ...signIn };
        const logger = createLogger({ service: 'api', level: 'debug', format: 'json', write: line => void lines.push(line) });
        app = createApp(db, 'DEV', undefined, logger, { editorUrl: 'http://localhost', now: () => new Date(clock), signIn: methods });
        return methods;
    };
    const browser = () => new Browser(() => app);
    const newPerson = () => {
        const sub = `person-${++count}`;
        return { sub, email: `${sub}@example.com` };
    };
    const through = async (from: Browser, body: Record<string, unknown>, signIn: FakeSignIn = {}, method = 'company') =>
        from.comeBack((method === 'company' ? company : partner).signIn(await from.startSignIn(method, body), signIn));
    const signIn = (from: Browser, claims: FakeSignIn['claims'], method = 'company') =>
        through(from, { purpose: 'sign-in' }, { claims }, method);
    const invite = async (email: string) => {
        const { status, body } = await root.post('/admin/users', { name: 'Ana', email });
        expect(status).toBe(201);
        return { id: body.id as string, token: body.link.token as string };
    };
    const linked = async (person = newPerson(), method = 'company') => {
        const { id, token } = await invite(person.email);
        const from = browser();
        expect(await through(from, { purpose: 'invitation', token }, { claims: person }, method)).toBe('/');
        return { ...person, id, from };
    };
    const me = async (from: Browser) => (await from.get('/me')).body;
    const statusOf = async (id: string) => (await db.query<{ status: string }>('SELECT status FROM users WHERE id = $1', [id]))[0]!.status;
    const eventsOf = async (email: string, filter = '') =>
        (await root.get(`/admin/audit?user=${email}${filter}`)).body.items as {
            action: string;
            result: string;
            details: Record<string, string>;
        }[];

    beforeAll(async () => {
        db = await openDatabase('memory://');
        [company, partner] = await Promise.all([fakeOidc(), fakeOidc()]);
    });
    afterAll(async () => {
        await Promise.all([db.close(), company.stop(), partner.stop()]);
    });
    beforeEach(async () => {
        clock = Date.now();
        lines = [];
        company.comeBack();
        await db.query('DELETE FROM sign_in_attempts');
        await db.query('UPDATE users SET is_admin = false');
        configure();
        rootId = await insertUser(db, 'Root', true);
        await setPassword(db, rootId, PASSWORD);
        root = browser();
        expect((await root.post('/auth/password', { email: `${rootId}@example.com`, password: PASSWORD })).status).toBe(200);
    });

    describe('an identity already linked', () => {
        test('signs in, and goes on to the page asked for', async () => {
            const { sub, id } = await linked();
            const from = browser();
            const next = '/w/acme/projects?tab=1#top';
            expect(await through(from, { purpose: 'sign-in', next }, { claims: { sub } })).toBe(`/login?${new URLSearchParams({ next })}`);
            expect(await me(from)).toMatchObject({ id });
            expect((await from.get('/auth/sessions')).body.items[0]).toMatchObject({ current: true, method: 'company' });
        });

        test.each([
            ['not verified', { email_verified: false }],
            ['not said to be verified', { email_verified: undefined }],
            ['another one', { email: 'someone.else@example.com' }],
            ['missing', { email: undefined, email_verified: undefined }],
        ])('signs in with an email that is %s', async (_, claims) => {
            const { sub, email, id } = await linked();
            const from = browser();
            expect(await signIn(from, { sub, email, ...claims })).toBe('/login?');
            expect(await me(from)).toMatchObject({ id, email });
        });

        test('is of one provider: the same subject at another is another person', async () => {
            const { sub, email } = await linked();
            const from = browser();
            expect(await signIn(from, { sub, email }, 'partner')).toBe('/login?refused=unknown-user');
            expect((await from.get('/me')).status).toBe(401);
        });

        test('takes the place of the session the browser had', async () => {
            const [first, second] = [await linked(), await linked()];
            const { from } = first;
            const old = new Map(from.cookies);
            await signIn(from, { sub: second.sub });
            expect(await me(from)).toMatchObject({ id: second.id });
            const before = browser();
            old.forEach((value, name) => before.cookies.set(name, value));
            expect((await before.get('/me')).status).toBe(401);
        });

        test('of a deactivated user is refused, and does not reactivate them', async () => {
            const { sub, email, id } = await linked();
            expect((await root.post(`/admin/users/${id}/deactivate`)).status).toBe(200);
            const from = browser();
            expect(await signIn(from, { sub, email })).toBe('/login?refused=unknown-user');
            expect((await from.get('/me')).status).toBe(401);
            expect(await statusOf(id)).toBe('deactivated');
            expect((await eventsOf(email))[0]).toMatchObject({
                action: 'sign-in',
                result: 'failure',
                details: { method: 'company', refused: 'unknown-user' },
            });
        });
    });

    test('an identity nobody has is refused, even with the proven email of an active user or of an invited one', async () => {
        const invited = newPerson();
        const { id } = await invite(invited.email);
        for (const email of [`${rootId}@example.com`, invited.email]) {
            const from = browser();
            expect(await signIn(from, { sub: newPerson().sub, email })).toBe('/login?refused=unknown-user');
            expect((await from.get('/me')).status).toBe(401);
        }
        expect(await statusOf(id)).toBe('invited');
    });

    describe('the answer of the provider', () => {
        test.each<[string, FakeSignIn]>([
            ['a wrong signature', { signature: 'wrong' }],
            ['the signature of a key that is not its own', { signature: 'another-key' }],
            ['no signature', { signature: 'none' }],
            ['another nonce', { claims: { nonce: 'another' } }],
            ['no nonce', { claims: { nonce: undefined } }],
            ['another issuer', { claims: { iss: 'http://localhost:1' } }],
            ['another client', { claims: { aud: 'another' } }],
            ['an ID token out of date', { claims: { exp: 1 } }],
            ['no subject', { claims: { sub: undefined } }],
        ])('with %s is refused', async (_, wrong) => {
            const { sub } = await linked();
            const from = browser();
            const answer = { ...wrong, claims: { sub, ...wrong.claims } };
            expect(await through(from, { purpose: 'sign-in' }, answer)).toBe('/login?refused=failed');
            expect((await from.get('/me')).status).toBe(401);
        });

        test('is taken once, by the browser that asked and for ten minutes', async () => {
            const { sub } = await linked();
            const from = browser();
            const start = async () => company.signIn(await from.startSignIn('company', { purpose: 'sign-in' }), { claims: { sub } });
            const expired = '/login?refused=expired';

            const back = await start();
            const other = browser();
            expect(await other.comeBack(back)).toBe(expired);
            await other.startSignIn('company', { purpose: 'sign-in' });
            expect(await other.comeBack(back)).toBe(expired);
            expect((await other.get('/me')).status).toBe(401);
            expect(await from.comeBack(back)).toBe('/login?');
            expect(await from.comeBack(back)).toBe(expired);

            const wrongState = await start();
            wrongState.searchParams.set('state', 'another');
            expect(await from.comeBack(wrongState)).toBe(expired);
            wrongState.searchParams.delete('state');
            expect(await from.comeBack(wrongState)).toBe(expired);

            const elsewhere = await start();
            elsewhere.pathname = elsewhere.pathname.replace('company', 'partner');
            expect(await from.comeBack(elsewhere)).toBe(expired);

            const late = await start();
            clock += 10 * MINUTE;
            expect(await from.comeBack(late)).toBe(expired);
        });

        test('two tabs may be on their way at once', async () => {
            const { sub } = await linked();
            const from = browser();
            const [first, second] = [
                await from.startSignIn('company', { purpose: 'sign-in', next: '/runs' }),
                await from.startSignIn('company', { purpose: 'sign-in' }),
            ];
            expect(await from.comeBack(company.signIn(second, { claims: { sub } }))).toBe('/login?');
            expect(await from.comeBack(company.signIn(first, { claims: { sub } }))).toBe('/login?next=%2Fruns');
        });

        test('that is an error goes back to where it started, with words of ours only', async () => {
            const from = browser();
            const refused = async (error: string) => {
                const address = await from.startSignIn('company', { purpose: 'sign-in', next: '/runs' });
                const back = company.signIn(address);
                back.searchParams.delete('code');
                back.searchParams.set('error', error);
                back.searchParams.set('error_description', 'Call this number');
                return from.comeBack(back);
            };
            expect(await refused('access_denied')).toBe('/login?next=%2Fruns&refused=cancelled');
            expect(await refused('server_error')).toBe('/login?next=%2Fruns&refused=failed');
        });

        test('leaves no secret in the log nor in the audit', async () => {
            const { token } = await invite(newPerson().email);
            const from = browser();
            const address = await from.startSignIn('company', { purpose: 'invitation', token });
            const { state, nonce } = Object.fromEntries(new URL(address).searchParams) as Record<string, string>;
            const back = company.signIn(address, { signature: 'wrong' });
            expect(address).not.toContain(token);
            expect(await from.comeBack(back)).toBe('/invite?refused=failed');
            const kept = `${lines.join('\n')}\n${JSON.stringify(await db.query('SELECT * FROM audit_events'))}`;
            expect(kept).toContain('/auth/oidc/company/return');
            for (const secret of [
                token,
                state!,
                nonce!,
                back.searchParams.get('code')!,
                CLIENT.clientSecret,
                'eyJ',
                ...from.cookies.values(),
            ]) {
                expect(kept).not.toContain(secret);
            }
        });
    });

    test('comes back to the address of the editor, whatever the request says its own is', async () => {
        const answer = await app.request('http://evil.example.com/auth/oidc/company/start', {
            method: 'POST',
            headers: { origin: 'http://localhost', 'x-forwarded-host': 'evil.example.com', 'content-type': 'application/json' },
            body: JSON.stringify({ purpose: 'sign-in' }),
        });
        const asked = new URL(((await answer.json()) as { url: string }).url).searchParams;
        expect(asked.get('redirect_uri')).toBe('http://localhost/api/auth/oidc/company/return');
        expect(Object.fromEntries(asked)).toMatchObject({
            response_type: 'code',
            code_challenge_method: 'S256',
            scope: 'openid email profile',
        });
        expect(answer.headers.get('set-cookie')).toMatch(/^__Host-flowtinus-sign-in=.*HttpOnly; Secure; SameSite=Lax/);
        expect(answer.headers.get('cache-control')).toBe('no-store');
    });

    test('starts only from the editor, and goes on to no other address', async () => {
        const foreign = new Browser(() => app, 'https://evil.example.com');
        expect((await foreign.post('/auth/oidc/company/start', { purpose: 'sign-in' })).status).toBe(403);
        for (const next of [
            'https://evil.example.com',
            '//evil.example.com',
            '/\\evil.example.com',
            '/\t/evil.example.com',
            'runs',
            '/a\0',
        ]) {
            const { status, body } = await browser().post('/auth/oidc/company/start', { purpose: 'sign-in', next });
            expect([next, status, Object.keys(body.error?.fields ?? {})]).toEqual([next, 400, ['next']]);
        }
        expect((await browser().post('/auth/oidc/other/start', { purpose: 'sign-in' })).status).toBe(404);
    });

    test('a provider that is down stops nothing else, and is asked again', async () => {
        const { sub, id } = await linked();
        company.goDown();
        configure();
        const from = browser();
        const refused = await from.post('/auth/oidc/company/start', { purpose: 'sign-in' });
        expect(refused).toMatchObject({
            status: 502,
            body: { error: { code: 'unavailable', message: expect.stringContaining('COMPANY') } },
        });
        expect((await from.post('/auth/password', { email: `${rootId}@example.com`, password: PASSWORD })).status).toBe(200);
        expect(await signIn(browser(), { sub: 'nobody' }, 'partner')).toBe('/login?refused=unknown-user');

        company.comeBack();
        const back = company.signIn(await from.startSignIn('company', { purpose: 'sign-in' }), { claims: { sub } });
        company.goDown();
        expect(await from.comeBack(back)).toBe('/login?refused=unavailable');
        company.comeBack();
        expect(await signIn(from, { sub })).toBe('/login?');
        expect(await me(from)).toMatchObject({ id });
    });

    test('the refusals count for the address, and past the limit are not recorded', async () => {
        const from = browser();
        const address = '203.0.113.7';
        const attempt = async () => {
            const { body } = await from.send('POST', '/auth/oidc/company/start', { purpose: 'sign-in' }, address);
            const back = company.signIn(body.url, { claims: { sub: 'nobody' } });
            await from.send('GET', `${back.pathname.replace('/api', '')}${back.search}`, undefined, address);
        };
        const failures = async () =>
            (await db.query("SELECT 1 FROM audit_events WHERE action = 'sign-in' AND result = 'failure' AND address = $1", [address]))
                .length;
        for (let i = 0; i < 32; i++) {
            await attempt();
        }
        expect(await failures()).toBe(30);
    });

    describe('an invitation', () => {
        test('is finished with the identity whose proven email is the one invited, whatever its case', async () => {
            const { sub, email } = newPerson();
            const { id, token } = await invite(email);
            const from = browser();
            expect(await through(from, { purpose: 'invitation', token }, { claims: { sub, email: email.toUpperCase() } })).toBe('/');
            expect(await me(from)).toMatchObject({ id, email, name: 'Ana' });
            expect(await hasPassword(db, id)).toBe(false);
            expect((await eventsOf(email)).map(e => e.action)).toEqual([
                'sign-in',
                'invitation-accepted',
                'identity-linked',
                'invitation-created',
            ]);
            expect((await browser().post('/auth/invitation/read', { token })).status).toBe(404);
        });

        test('with another email says why, and the link still works', async () => {
            const { sub, email } = newPerson();
            const { id, token } = await invite(email);
            const from = browser();
            const claims = { sub, email: 'a.different@example.com' };
            expect(await through(from, { purpose: 'invitation', token }, { claims })).toBe('/invite?refused=email-mismatch');
            expect(await statusOf(id)).toBe('invited');
            expect((await eventsOf(email))[0]).toMatchObject({
                action: 'invitation-accepted',
                result: 'failure',
                details: { method: 'company', refused: 'email-mismatch', email: claims.email },
            });
            expect(await signIn(browser(), { sub })).toBe('/login?refused=unknown-user');
            expect(await through(from, { purpose: 'invitation', token }, { claims: { sub, email } })).toBe('/');
        });

        test.each<[string, boolean, FakeSignIn, string]>([
            ['said to be verified', false, { claims: { email_verified: true } }, '/'],
            ['said not to be', false, { claims: { email_verified: false } }, '/invite?refused=email-unverified'],
            [
                'said not to be, where a missing claim is trusted',
                true,
                { claims: { email_verified: false } },
                '/invite?refused=email-unverified',
            ],
            ['not said to be', false, { claims: { email_verified: undefined } }, '/invite?refused=email-unverified'],
            ['not said to be, where that is trusted', true, { claims: { email_verified: undefined } }, '/'],
            [
                'said in some other way, where a missing claim is trusted',
                true,
                { claims: { email_verified: null } },
                '/invite?refused=email-unverified',
            ],
        ])('with an email %s', async (_, trustEmailWhenUnverifiedClaimMissing, answer, page) => {
            configure({ providers: [provider('company', company, { trustEmailWhenUnverifiedClaimMissing })] });
            const person = newPerson();
            const { token } = await invite(person.email);
            const claims = { ...person, ...answer.claims };
            expect(await through(browser(), { purpose: 'invitation', token }, { claims })).toBe(page);
        });

        test('with no email is refused, a user name that looks like one included', async () => {
            configure({ providers: [provider('company', company, { trustEmailWhenUnverifiedClaimMissing: true })] });
            const { sub, email } = newPerson();
            const { token } = await invite(email);
            const claims = { sub, email: undefined, email_verified: undefined, preferred_username: email };
            for (const userinfo of [undefined, { preferred_username: email }]) {
                expect(await through(browser(), { purpose: 'invitation', token }, { claims, userinfo })).toBe(
                    '/invite?refused=email-missing',
                );
            }
        });

        test('takes the email from the userinfo when the ID token has none, with the verification said there', async () => {
            const { sub, email } = newPerson();
            const { token } = await invite(email);
            const claims = { sub, email: undefined, email_verified: true };
            const said = (email_verified?: boolean) =>
                through(browser(), { purpose: 'invitation', token }, { claims, userinfo: { email, email_verified } });
            expect(await said(undefined)).toBe('/invite?refused=email-unverified');
            expect(await said(true)).toBe('/');
        });

        test('with the identity of another user is refused, and the link still works', async () => {
            const other = await linked();
            const { email } = newPerson();
            const { id, token } = await invite(email);
            const from = browser();
            expect(await through(from, { purpose: 'invitation', token }, { claims: { sub: other.sub, email } })).toBe(
                '/invite?refused=identity-taken',
            );
            expect(await statusOf(id)).toBe('invited');
            expect((await from.post('/auth/invitation', { token, password: PASSWORD })).status).toBe(200);
        });

        test('voided while the person was at the provider is refused', async () => {
            const person = newPerson();
            const { id, token } = await invite(person.email);
            const from = browser();
            const back = company.signIn(await from.startSignIn('company', { purpose: 'invitation', token }), { claims: person });
            await root.post(`/admin/users/${id}/invitation`);
            expect(await from.comeBack(back)).toBe('/invite?refused=link-void');
            expect((await from.post('/auth/oidc/company/start', { purpose: 'invitation', token })).status).toBe(404);
            expect(await signIn(from, person)).toBe('/login?refused=unknown-user');
        });

        test('has an email of its own at one provider: it voids the link, is recorded, and is not the email of the user', async () => {
            const person = newPerson();
            const { id, token } = await invite(person.email);
            const there = `at-company-${person.email}`;
            const path = `/admin/users/${id}/invitation/provider-email`;
            expect((await root.send('PUT', path, { method: 'other', email: there })).body.error.fields).toHaveProperty('method');
            expect((await root.send('PUT', path, { method: 'company', email: 'nothing' })).body.error.fields).toHaveProperty('email');
            const changed = await root.send('PUT', path, { method: 'company', email: there });
            expect(changed.status).toBe(200);
            const fresh = changed.body.link.token as string;

            expect((await browser().post('/auth/invitation/read', { token })).status).toBe(404);
            expect((await browser().post('/auth/invitation/read', { token: fresh })).body).toEqual({ name: 'Ana', email: person.email });
            expect((await eventsOf(person.email))[0]).toMatchObject({
                action: 'invitation-corrected',
                details: { method: 'company', emailAtProvider: there },
            });
            const [listed] = (await root.get(`/admin/users?search=${person.email}`)).body.items;
            expect(listed).toMatchObject({ email: person.email, providerEmail: { method: 'company', email: there } });

            const accept = (email: string, method: string, use = fresh) =>
                through(browser(), { purpose: 'invitation', token: use }, { claims: { sub: person.sub, email } }, method);
            expect(await accept(person.email, 'company')).toBe('/invite?refused=email-mismatch');
            expect(await accept(there, 'partner')).toBe('/invite?refused=email-mismatch');
            const again = (await root.post(`/admin/users/${id}/invitation`)).body.link.token as string;
            expect(await accept(there, 'company', again)).toBe('/');
            const [user] = (await root.get(`/admin/users?search=${person.email}`)).body.items;
            expect(user).toMatchObject({ id, email: person.email, status: 'active', providerEmail: null });
            expect((await root.send('PUT', path, { method: 'company', email: there })).status).toBe(409);
        });

        test('corrected, forgets the email at the provider', async () => {
            const { email } = newPerson();
            const { id } = await invite(email);
            await root.send('PUT', `/admin/users/${id}/invitation/provider-email`, { method: 'company', email: 'wrong@example.com' });
            const right = newPerson().email;
            expect((await root.send('PUT', `/admin/users/${id}/email`, { email: right })).status).toBe(200);
            expect((await root.get(`/admin/users?search=${right}`)).body.items).toMatchObject([{ id, providerEmail: null }]);
        });
    });

    describe('access recovery', () => {
        test('links an identity, ends every session and opens none', async () => {
            const { id, email, from: old } = await linked();
            clock += 1000;
            const { token } = (await root.post(`/admin/users/${id}/recovery`)).body.link;
            const from = browser();
            const claims = { sub: newPerson().sub, email: undefined };
            expect(await through(from, { purpose: 'recovery', token }, { claims }, 'partner')).toBe('/recover?done=true');
            expect((await from.get('/me')).status).toBe(401);
            expect((await old.get('/me')).status).toBe(401);
            expect(await signIn(from, claims, 'partner')).toBe('/login?');
            expect(await me(from)).toMatchObject({ id });
            expect((await from.get('/auth/own-methods')).body).toEqual({
                password: false,
                identities: [
                    { id: expect.any(String), method: 'company', name: 'COMPANY', linkedAt: expect.any(String) },
                    { id: expect.any(String), method: 'partner', name: 'PARTNER', linkedAt: expect.any(String) },
                ],
            });
            const actions = (await eventsOf(email)).map(e => e.action);
            expect(actions.slice(0, 5)).toEqual(['sign-in', 'session-ended', 'recovery-used', 'identity-linked', 'recovery-created']);
            expect((await from.post('/auth/oidc/company/start', { purpose: 'recovery', token })).status).toBe(404);
        });

        test('with the identity the user already has works, and with that of another is refused', async () => {
            const [ana, bia] = [await linked(), await linked()];
            const { token } = (await root.post(`/admin/users/${ana.id}/recovery`)).body.link;
            const recover = (sub: string) => through(browser(), { purpose: 'recovery', token }, { claims: { sub } });
            expect(await recover(bia.sub)).toBe('/recover?refused=identity-taken');
            expect(await me(ana.from)).toMatchObject({ id: ana.id });
            expect(await recover(ana.sub)).toBe('/recover?done=true');
        });
    });

    describe('the setup', () => {
        const ROOT = { name: 'First', email: 'first@example.com' };
        const reopen = async () => {
            await db.exec('UPDATE server_setup SET done_at = NULL, code_hash = NULL, code_expires_at = NULL');
            await db.exec("UPDATE users SET email = id || '@gone.example.com' WHERE email = 'first@example.com'");
            await db.exec("DELETE FROM user_emails WHERE email = 'first@example.com'");
            return (await makeSetupCode(db, new Date(clock)))!;
        };

        test('makes the first server admin with an identity and no password, once', async () => {
            configure({ password: false });
            const code = await reopen();
            const [from, late] = [browser(), browser()];
            const sub = newPerson().sub;
            const body = { purpose: 'setup', code, ...ROOT };
            const back = company.signIn(await late.startSignIn('company', body), { claims: { sub: newPerson().sub } });
            expect(await through(from, body, { claims: { sub, email: undefined } })).toBe('/');
            expect(await me(from)).toMatchObject({ ...ROOT, isAdmin: true });
            expect(await late.comeBack(back)).toBe('/setup?refused=setup-over');
            expect((await late.get('/me')).status).toBe(401);
            expect((await late.post('/auth/oidc/company/start', body)).status).toBe(409);
            expect(await hasPassword(db, (await me(from)).id)).toBe(false);
        });

        test('refuses a wrong code before leaving, and keeps a good one through a refusal', async () => {
            const { sub } = await linked();
            const code = await reopen();
            const from = browser();
            const start = (fields: Record<string, string>) =>
                from.post('/auth/oidc/company/start', { purpose: 'setup', code, ...ROOT, ...fields });
            expect((await start({ code: 'AAAA' })).body.error).toMatchObject({ code: 'forbidden', fields: { code: expect.any(String) } });
            expect((await start({ email: 'none' })).body.error.fields).toHaveProperty('email');
            const setUp = (claims: FakeSignIn['claims'], fields = {}) =>
                through(from, { purpose: 'setup', code, ...ROOT, ...fields }, { claims });
            expect(await setUp({ sub })).toBe('/setup?refused=identity-taken');
            expect(await setUp({ sub: newPerson().sub }, { email: `${rootId}@example.com` })).toBe('/setup?refused=email-taken');
            const replaced = company.signIn(await from.startSignIn('company', { purpose: 'setup', code, ...ROOT }));
            const newer = (await makeSetupCode(db, new Date(clock)))!;
            expect(await from.comeBack(replaced)).toBe('/setup?refused=code-void');
            expect(await through(from, { purpose: 'setup', ...ROOT, code: newer }, { claims: { sub: newPerson().sub } })).toBe('/');
        });
    });

    describe('the methods of the server', () => {
        test('are listed by their names, with nothing else of theirs', async () => {
            expect((await browser().get('/auth/methods')).body).toEqual({
                password: true,
                providers: [
                    { id: 'company', name: 'COMPANY' },
                    { id: 'partner', name: 'PARTNER' },
                ],
            });
        });

        test('without the password, nothing takes or sets one', async () => {
            const { from, id } = await linked();
            const { token } = await invite(newPerson().email);
            const recovery = (await root.post(`/admin/users/${id}/recovery`)).body.link.token as string;
            const code = 'AAAA';
            configure({ password: false });
            const refused = async (answer: Promise<{ status: number }>) => expect((await answer).status).toBe(409);
            await refused(browser().post('/auth/password', { email: `${rootId}@example.com`, password: PASSWORD }));
            await refused(browser().post('/auth/invitation', { token, password: PASSWORD }));
            await refused(browser().post('/auth/recovery', { token: recovery, password: PASSWORD }));
            await refused(browser().post('/auth/setup', { code, name: 'A', email: 'a@example.com', password: PASSWORD }));
            await refused(from.post('/auth/reauthenticate', { password: PASSWORD }));
            await refused(from.send('PUT', '/auth/password', { password: PASSWORD }));
            expect((await browser().post('/auth/invitation/read', { token })).status).toBe(200);
            expect((await browser().get('/auth/methods')).body.password).toBe(false);
        });

        test('one taken out ends its sessions, recorded, and its links work again when it returns, those sessions do not', async () => {
            const { sub, email, from, id } = await linked();
            const other = await linked(newPerson(), 'partner');
            const without = configure({ providers: [provider('partner', partner)] });
            expect((await from.get('/me')).status).toBe(401);
            const start = () => endSessionsOfRemovedMethods(db, without, SESSION_LIMITS, new Date(clock));
            await start();
            expect(await start()).toBe(0);
            expect((await eventsOf(email))[0]).toMatchObject({
                action: 'session-ended',
                actor: { kind: 'command' },
                details: { method: 'company' },
            });
            expect((await eventsOf(email)).filter(e => e.action === 'session-ended')).toHaveLength(1);
            expect((await browser().post('/auth/oidc/company/start', { purpose: 'sign-in' })).status).toBe(404);
            expect(await me(other.from)).toMatchObject({ id: other.id });

            const returned = configure({ providers: [provider('company', company, { name: 'Renamed' }), provider('partner', partner)] });
            expect((await from.get('/me')).status).toBe(401);
            expect(await signIn(from, { sub })).toBe('/login?');
            expect(await me(from)).toMatchObject({ id });
            expect(await endSessionsOfRemovedMethods(db, returned, SESSION_LIMITS, new Date(clock))).toBe(0);
        });

        test('the password taken out ends its sessions and keeps the passwords', async () => {
            const without = configure({ password: false });
            expect(await endSessionsOfRemovedMethods(db, without, SESSION_LIMITS, new Date(clock))).toBeGreaterThan(0);
            configure();
            expect((await root.get('/me')).status).toBe(401);
            expect((await root.post('/auth/password', { email: `${rootId}@example.com`, password: PASSWORD })).status).toBe(200);
        });
    });

    test('what asks for a recent authentication takes the one the provider says, and none when it does not say', async () => {
        const { sub } = await linked();
        const from = browser();
        const token = async () => (await from.post('/tokens', { name: 'agent', scopes: ['flows:read'] })).status;
        const ago = (ms: number) => Math.floor((clock - ms) / 1000);
        await signIn(from, { sub, auth_time: ago(9 * MINUTE) });
        expect(await token()).toBe(201);
        clock += 2 * MINUTE;
        expect(await token()).toBe(403);
        await signIn(from, { sub, auth_time: ago(60 * MINUTE) });
        expect(await token()).toBe(403);
        await signIn(from, { sub, auth_time: undefined });
        expect(await token()).toBe(403);
        await signIn(from, { sub, auth_time: ago(-60 * MINUTE) });
        expect(await token()).toBe(201);
        clock += 11 * MINUTE;
        expect(await token()).toBe(403);
    });
});
