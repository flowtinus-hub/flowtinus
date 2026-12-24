import type { OidcProvider } from '#shared/config/sign-in-methods';

type Claims = Record<string, unknown>;

export type FakeSignIn = {
    /** over the usual claims; undefined leaves one out */
    claims?: Claims;
    /** what the userinfo endpoint adds; without it there is no answer there */
    userinfo?: Claims;
    signature?: 'wrong' | 'none' | 'another-key';
};

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const newKeys = () => crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export const CLIENT = { clientId: 'flowtinus', clientSecret: 'the secret of the tests' };

export const providerAt = (issuer: string, id: string, more: Partial<OidcProvider> = {}): OidcProvider => ({
    id,
    name: id.toUpperCase(),
    issuer,
    ...CLIENT,
    trustEmailWhenUnverifiedClaimMissing: false,
    linkByEmail: false,
    provision: false,
    ...more,
});

export async function fakeOidc() {
    const keys = await newKeys();
    const otherKeys = await newKeys();
    const codes = new Map<string, { asked: URLSearchParams; signIn: FakeSignIn }>();
    const userinfo = new Map<string, Claims>();
    let down = false;
    const requests: string[] = [];

    const server = Bun.serve({
        port: 0,
        fetch: async (request): Promise<Response> => {
            const { pathname } = new URL(request.url);
            requests.push(pathname);
            if (down) {
                return new Response('down', { status: 503 });
            }
            if (pathname === '/.well-known/openid-configuration') {
                return Response.json({
                    issuer,
                    authorization_endpoint: `${issuer}/authorize`,
                    token_endpoint: `${issuer}/token`,
                    userinfo_endpoint: `${issuer}/userinfo`,
                    jwks_uri: `${issuer}/keys`,
                    response_types_supported: ['code'],
                    id_token_signing_alg_values_supported: ['RS256', 'none'],
                });
            }
            if (pathname === '/keys') {
                return Response.json({
                    keys: [{ ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'one', use: 'sig', alg: 'RS256' }],
                });
            }
            if (pathname === '/token') {
                return token(request);
            }
            const claims = userinfo.get(request.headers.get('authorization') ?? '');
            return claims ? Response.json(claims) : new Response('no', { status: 401 });
        },
    });
    const issuer: string = `http://localhost:${server.port}`;

    const basic = `Basic ${btoa(`${encodeURIComponent(CLIENT.clientId)}:${encodeURIComponent(CLIENT.clientSecret).replaceAll('%20', '+')}`)}`;

    async function token(request: Request): Promise<Response> {
        const form = new URLSearchParams(await request.text());
        const issued = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verifier = new Bun.CryptoHasher('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (request.headers.get('authorization') !== basic) {
            return Response.json({ error: 'invalid_client' }, { status: 401 });
        }
        if (
            !issued ||
            issued.asked.get('code_challenge_method') !== 'S256' ||
            issued.asked.get('code_challenge') !== verifier ||
            issued.asked.get('redirect_uri') !== form.get('redirect_uri')
        ) {
            return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }

        const { asked, signIn } = issued;
        const now = Math.floor(Date.now() / 1000);
        const claims = {
            iss: issuer,
            aud: CLIENT.clientId,
            iat: now,
            exp: now + 60,
            nonce: asked.get('nonce') ?? undefined,
            sub: 'ana',
            email: 'ana@example.com',
            email_verified: true,
            auth_time: now,
            ...signIn.claims,
        };
        const access = crypto.randomUUID();
        if (signIn.userinfo) {
            userinfo.set(`Bearer ${access}`, { sub: claims.sub, ...signIn.userinfo });
        }
        return Response.json({ access_token: access, token_type: 'Bearer', id_token: await signed(claims, signIn.signature) });
    }

    async function signed(claims: Claims, signature: FakeSignIn['signature']): Promise<string> {
        const head = { alg: signature === 'none' ? 'none' : 'RS256', kid: 'one' };
        const content = `${encoded(head)}.${encoded(claims)}`;
        if (signature === 'none') {
            return `${content}.`;
        }
        const key = signature === 'another-key' ? otherKeys.privateKey : keys.privateKey;
        const bytes = new Uint8Array(await crypto.subtle.sign(RSA.name, key, Buffer.from(content)));
        if (signature === 'wrong') {
            bytes[0]! ^= 1;
        }
        return `${content}.${Buffer.from(bytes).toString('base64url')}`;
    }

    return {
        issuer,
        requests,
        /** the person signs in at the address the browser was sent to, and is sent back to the one this answers */
        signIn(address: string, signIn: FakeSignIn = {}): URL {
            const asked = new URL(address).searchParams;
            const code = crypto.randomUUID();
            codes.set(code, { asked, signIn });
            const back = new URL(asked.get('redirect_uri')!);
            back.search = String(new URLSearchParams({ code, state: asked.get('state')! }));
            return back;
        },
        goDown: () => void (down = true),
        comeBack: () => void (down = false),
        stop: () => server.stop(true),
    };
}

export type FakeOidc = Awaited<ReturnType<typeof fakeOidc>>;
