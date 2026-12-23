import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { DEV_PAT } from '#shared/database/seed-dev';

const MAIN = {
    api: fileURLToPath(new URL('../../api/server.ts', import.meta.url)),
    supervisor: fileURLToPath(new URL('../../supervisor/main.ts', import.meta.url)),
};
const KEY = `v1:${Buffer.alloc(32, 9).toString('base64')}`;
const UNSET = {
    SECRETS_KEYS: '',
    SEED_DEV: '',
    SEED_DEV_PAT: '',
    EDITOR_URL: '',
    LOCAL_REPO: '',
    PASSWORD_SIGN_IN: '',
    OIDC_PROVIDERS: '',
};
const DOWN = JSON.stringify([{ id: 'down', name: 'Down', issuer: 'http://localhost:1', clientId: 'flowtinus' }]);

const start = (process_: keyof typeof MAIN, env: Record<string, string>) =>
    Bun.spawn(['bun', MAIN[process_]], {
        env: { ...process.env, ...UNSET, DATABASE_URL: 'memory://', ...env },
        stdout: 'pipe',
        stderr: 'pipe',
    });

describe('the processes at startup', () => {
    test.concurrent.each<[keyof typeof MAIN, Record<string, string>, string]>([
        ['api', { ENVIRONMENT: 'PROD', SEED_DEV: 'true' }, 'SEED_DEV=true is only for ENVIRONMENT=DEV'],
        ['supervisor', { ENVIRONMENT: 'PROD', SEED_DEV: 'true' }, 'SEED_DEV=true is only for ENVIRONMENT=DEV'],
        ['api', { ENVIRONMENT: 'DEV', EDITOR_URL: 'https://flows.example.com' }, 'SECRETS_KEYS is required'],
        ['supervisor', { ENVIRONMENT: 'DEV' }, 'SECRETS_KEYS is required'],
        ['api', { ENVIRONMENT: 'DEV', SECRETS_KEYS: KEY }, 'EDITOR_URL is required'],
        ['api', { ENVIRONMENT: 'DEV', SEED_DEV: 'true', PASSWORD_SIGN_IN: 'false' }, 'no sign-in method'],
        ['api', { ENVIRONMENT: 'DEV', SEED_DEV: 'true', OIDC_PROVIDERS: '[{}]' }, 'OIDC_PROVIDERS: provider 1: id'],
    ])(
        'the %s refuses %o',
        async (name, env, reason) => {
            const child = start(name, env);
            const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
            expect(code).not.toBe(0);
            expect(err).toContain(reason);
        },
        60_000,
    );

    test.concurrent.each([
        ['ENVIRONMENT=DEV alone seeds nothing', { ENVIRONMENT: 'DEV', SECRETS_KEYS: KEY, EDITOR_URL: 'https://flows.example.com' }, 401],
        ['SEED_DEV=true seeds', { ENVIRONMENT: 'DEV', SEED_DEV: 'true' }, 200],
        ['a provider that does not answer stops nothing', { ENVIRONMENT: 'DEV', SEED_DEV: 'true', OIDC_PROVIDERS: DOWN }, 200],
    ])(
        '%s',
        async (_, env, status) => {
            const probe = Bun.serve({ port: 0, fetch: () => new Response() });
            const port = probe.port;
            await probe.stop(true);
            const child = start('api', { ...(env as Record<string, string>), API_PORT: String(port) });
            try {
                const up = () =>
                    fetch(`http://localhost:${port}/health`).then(
                        r => r.ok,
                        () => false,
                    );
                while (child.exitCode === null && !(await up())) {
                    await Bun.sleep(100);
                }
                const answer = await fetch(`http://localhost:${port}/mcp`, {
                    method: 'POST',
                    headers: {
                        authorization: `Bearer ${DEV_PAT}`,
                        'content-type': 'application/json',
                        accept: 'application/json, text/event-stream',
                    },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
                });
                expect(answer.status).toBe(status);
            } finally {
                child.kill();
                await child.exited;
            }
        },
        60_000,
    );
});
