import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Network, Wait, type StartedTestContainer } from 'testcontainers';

setDefaultTimeout(90_000);

const file = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const stage = async (path: string, image: string) => new RegExp(`^FROM (${image}\\S+)`, 'm').exec(await Bun.file(file(path)).text())![1]!;

const DISCOVER = `
    import { discovery } from 'openid-client';
    console.log(await discovery(new URL(process.argv.at(-1)), 'x').then(c => c.serverMetadata().issuer, e => e.code ?? e.cause?.code));
`;
const BEHIND = `
    const echo = name => request => {
        const url = new URL(request.url);
        if (url.pathname === '/events') {
            const send = control => control.enqueue(new TextEncoder().encode('data: ' + Date.now() + '\\n\\n'));
            return new Response(
                new ReadableStream({
                    start(control) {
                        send(control);
                        setTimeout(() => (send(control), control.close()), 1500);
                    },
                }),
                { headers: { 'content-type': 'text/event-stream' } },
            );
        }
        if (url.pathname === '/.well-known/openid-configuration') {
            return Response.json({ issuer: 'https://' + request.headers.get('host') });
        }
        return Response.json({ name, path: request.url.slice(url.origin.length), headers: request.headers });
    };
    Bun.serve({ port: 5190, fetch: echo('server') });
    Bun.serve({ port: 8080, fetch: echo('keycloak') });
`;

const [caddy, bun] = await Promise.all([stage('proxy/Dockerfile', 'caddy:'), stage('flowtinus.server/Dockerfile', 'oven/bun:')]);
const network = await new Network().start().catch(() => null);
const behind =
    network &&
    (await new GenericContainer(bun)
        .withNetwork(network)
        .withNetworkAliases('api', 'keycloak')
        .withCommand(['bun', '-e', BEHIND])
        .withExposedPorts(5190)
        .withWaitStrategy(Wait.forHttp('/', 5190))
        .start());

describe.skipIf(!behind)('the reference proxy', () => {
    let proxy: StartedTestContainer;
    let ca: string;

    const at = (path: string, init: RequestInit = {}, host = 'localhost') =>
        fetch(`https://${host}:${proxy.getMappedPort(8443)}${path}`, { ...init, tls: { ca } });

    beforeAll(async () => {
        proxy = await new GenericContainer(caddy)
            .withNetwork(network!)
            .withCopyFilesToContainer([
                { source: file('proxy/Caddyfile'), target: '/etc/caddy/Caddyfile' },
                { source: file('proxy/start.sh'), target: '/usr/local/bin/start.sh', mode: 0o755 },
            ])
            .withCopyContentToContainer([
                { content: '<title>the editor</title>', target: '/srv/index.html' },
                { content: `let built;${' '.repeat(5_000)}`, target: '/srv/assets/index-abc.js' },
            ])
            .withTmpFs({ '/ca': 'rw' })
            .withCommand(['start.sh'])
            .withExposedPorts(8443)
            .withWaitStrategy(Wait.forLogMessage(/serving initial configuration/))
            .start();
        ca = (await proxy.exec(['cat', '/ca/root.crt'])).output;
        // Caddy says it serves before it has made the certificate of each address
        for (const host of ['localhost', 'keycloak.localhost']) {
            while (
                !(await at('/', {}, host).then(
                    () => true,
                    () => false,
                ))
            ) {
                await Bun.sleep(100);
            }
        }
    });
    afterAll(async () => {
        await Promise.all([behind?.stop(), proxy?.stop()]);
        await network?.stop();
    });

    test('every route of the editor is answered with its page, and an asset that is not there is not', async () => {
        for (const path of ['/', '/login', '/w/dev/projects/x/flows/y?tab=1', '/runs/a.b', '/provider-return', '/apis']) {
            const page = await at(path);
            expect([page.status, await page.text()], path).toEqual([200, '<title>the editor</title>']);
            expect(page.headers.get('cache-control'), path).toBe('no-cache');
        }
        const built = await at('/assets/index-abc.js');
        expect([built.status, (await built.text()).slice(0, 9)]).toEqual([200, 'let built']);
        expect(built.headers.get('cache-control')).toContain('immutable');
        for (const path of ['/assets/index-old.js', '/robots.txt']) {
            const missing = await at(path);
            expect([missing.status, await missing.text()], path).toEqual([404, '']);
            expect(missing.headers.get('cache-control'), path).toBeNull();
        }
    });

    test('/api goes to the server without it, and the rest of the address as it came', async () => {
        const path = '/w/dev/git/branches/feature%2Fx%20y?path=a%2Fb&code=1';
        expect(await (await at(`/api${path}`)).json()).toMatchObject({ name: 'server', path });
        expect(await (await at('/realms/flowtinus', {}, 'keycloak.localhost')).json()).toMatchObject({ name: 'keycloak' });
    });

    test('the address of who calls is written by the proxy, whatever the client says', async () => {
        const { headers } = (await (
            await at('/api/me', {
                headers: { 'x-forwarded-for': '198.51.100.7', 'x-forwarded-host': 'evil.example.com', 'x-forwarded-proto': 'http' },
            })
        ).json()) as { headers: Record<string, string> };
        expect(headers['x-forwarded-for']).not.toContain('198.51.100.7');
        expect(headers['x-forwarded-for']).toMatch(/^[\da-f.:]+$/);
        expect(headers['x-forwarded-host']).toStartWith('localhost');
        expect(headers['x-forwarded-proto']).toBe('https');
    });

    test('a stream of events comes as it is sent, not compressed', async () => {
        const started = performance.now();
        const answer = await at('/api/events', { headers: { 'accept-encoding': 'gzip, zstd' } });
        const reader = answer.body!.getReader();
        await reader.read();
        expect(performance.now() - started).toBeLessThan(1_200);
        expect(answer.headers.get('content-encoding')).toBeNull();
        while (!(await reader.read()).done) {}
        expect(performance.now() - started).toBeGreaterThan(1_300);
    });

    test('its certificate is taken by the sign-in through a provider only with its authority', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'flowtinus-proxy-test-'));
        await Bun.write(join(dir, 'root.crt'), ca);
        const issuer = `https://keycloak.localhost:${proxy.getMappedPort(8443)}`;
        const discover = async (authorities: string) => {
            const child = Bun.spawn(['bun', '-e', DISCOVER, issuer], {
                cwd: import.meta.dir,
                env: { ...process.env, NODE_EXTRA_CA_CERTS: authorities },
                stdout: 'pipe',
            });
            return (await new Response(child.stdout).text()).trim();
        };
        try {
            expect(await discover(join(dir, 'root.crt'))).toBe(issuer);
            expect(await discover('')).toContain('CERT');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('no address asked is in its log', async () => {
        await behind!.stop();
        expect((await at('/api/auth/oidc/x/return?code=SECRET')).status).toBe(502);
        let log = '';
        for await (const chunk of await proxy.logs()) {
            log += String(chunk);
            if (log.includes('"status":502')) {
                break;
            }
        }
        expect(log).not.toContain('SECRET');
    });
});
