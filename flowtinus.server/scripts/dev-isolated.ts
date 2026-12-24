import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { EDITOR_CMD, runApps } from '../../scripts/run-apps';
import { DEV_PAT, SEEDED_ADMIN, SEEDED_MEMBERS } from '../shared/database/seed-dev';

/*
 * `bun run dev:isolated` at the root: the api, the supervisor and the editor over a database of their own, on free ports,
 * beside a `bun run dev` or another of these. No .env is read; a setting goes as an argument (PASSWORD_SIGN_IN=false).
 * Nothing is left running when this process is killed: Testcontainers removes the database, runApps stops the rest.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OF_THE_SYSTEM =
    /^(path|pathext|home|homedrive|homepath|userprofile|appdata|localappdata|programdata|programfiles.*|systemroot|systemdrive|windir|comspec|temp|tmp|tmpdir|lang|lc_.*|shell|user|username)$/i;
const ITS_OWN = ['DATABASE_URL', 'API_PORT', 'EDITOR_PORT', 'EDITOR_URL', 'EDITOR_CACHE_DIR', 'GIT_CLONES_DIR'];

function settingsOf(args: string[]): Record<string, string> {
    return Object.fromEntries(
        args.map(arg => {
            const [, name, value] = /^([A-Z][A-Z0-9_]*)=(.*)$/s.exec(arg) ?? [];
            if (!name || ITS_OWN.includes(name)) {
                console.error(name ? `${name} is chosen by dev:isolated.` : `Not a setting (NAME=value): ${arg}`);
                process.exit(1);
            }
            return [name, value!];
        }),
    );
}

function freePorts(count: number): number[] {
    const servers = Array.from({ length: count }, () => Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() }));
    const ports = servers.map(server => server.port!);
    servers.forEach(server => void server.stop(true));
    return ports;
}

async function answers(url: string): Promise<void> {
    while (!(await fetch(url).catch(() => null))?.ok) {
        await Bun.sleep(250);
    }
}

const removeFolder = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

function isRunning(pid: number): boolean {
    try {
        return process.kill(pid, 0);
    } catch {
        return false;
    }
}

/** those of a process that was killed: it had no time to remove its own */
async function removeLeftFolders(): Promise<void> {
    const left = (await readdir(tmpdir())).filter(name => {
        const pid = /^flowtinus-isolated-(\d+)-/.exec(name)?.[1];
        return pid && !isRunning(Number(pid));
    });
    await Promise.all(left.map(name => removeFolder(join(tmpdir(), name))));
}

const settings = settingsOf(process.argv.slice(2));
await removeLeftFolders();
const [folder, database] = await Promise.all([
    mkdtemp(join(tmpdir(), `flowtinus-isolated-${process.pid}-`)),
    new PostgreSqlContainer('postgres:17.6-alpine').start(),
]);
const [apiPort, editorPort] = freePorts(2) as [number, number];
// not `localhost`: cookies ignore the port, and signing in here would end the session of a `bun run dev` in the same browser
const editorUrl = `http://127.0.0.1:${editorPort}`;
const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => OF_THE_SYSTEM.test(name))),
    ENVIRONMENT: 'DEV',
    SEED_DEV: 'true',
    ...settings,
    DATABASE_URL: database.getConnectionUri(),
    API_PORT: String(apiPort),
    EDITOR_PORT: String(editorPort),
    EDITOR_URL: editorUrl,
    EDITOR_CACHE_DIR: join(folder, 'vite'),
    GIT_CLONES_DIR: join(folder, 'git'),
    // reaches the workers too, which the supervisor starts
    BUN_OPTIONS: '--no-env-file',
};

runApps(
    [
        { name: 'server', cwd: ROOT, cmd: ['bun', '--watch', 'flowtinus.server/api/server.ts'], color: '\x1b[36m', env },
        { name: 'supervisor', cwd: ROOT, cmd: ['bun', '--watch', 'flowtinus.server/supervisor/main.ts'], color: '\x1b[33m', env },
        { name: 'editor', cwd: `${ROOT}flowtinus.editor`, cmd: EDITOR_CMD, color: '\x1b[35m', env },
    ],
    async () => {
        await database.stop();
        await removeFolder(folder);
    },
);

await Promise.all([answers(`http://127.0.0.1:${apiPort}/health`), answers(editorUrl)]);
console.log(
    [
        '',
        'READY',
        `editor    ${editorUrl}`,
        `api       http://127.0.0.1:${apiPort}`,
        `database  ${env.DATABASE_URL}`,
        ...(env.SEED_DEV === 'true'
            ? [
                  ...[SEEDED_ADMIN, ...SEEDED_MEMBERS].map(user => `user      ${user.email} / ${user.password}`),
                  `token     ${settings.SEED_DEV_PAT ?? DEV_PAT}`,
              ]
            : []),
        '',
    ].join('\n'),
);
