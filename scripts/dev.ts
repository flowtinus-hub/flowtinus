/*
 * `bun run dev` at the root: the api (flowtinus.server, :5190), the supervisor (its workers run the runs) and the
 * editor (flowtinus.editor, :5180) together.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EDITOR_CMD, runApps, type App } from './run-apps';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SERVER_ENV = `${ROOT}flowtinus.server/.env`;
const ENV_FILE = existsSync(SERVER_ENV) ? [`--env-file=${SERVER_ENV}`] : [];
const APPS: App[] = [
    // the api runs from the repository root, so --watch also restarts it when flowtinus.core changes (Bun watches only the
    // folder it runs in); its .env stays in flowtinus.server and is passed explicitly
    {
        name: 'server',
        cwd: ROOT,
        cmd: ['bun', '--watch', ...ENV_FILE, 'flowtinus.server/api/server.ts'],
        color: '\x1b[36m',
    },
    // restarted on a change like the api; the runs it had fail ("its supervisor stopped") and the new one goes on
    { name: 'supervisor', cwd: ROOT, cmd: ['bun', '--watch', ...ENV_FILE, 'flowtinus.server/supervisor/main.ts'], color: '\x1b[33m' },
    { name: 'editor', cwd: `${ROOT}flowtinus.editor`, cmd: EDITOR_CMD, color: '\x1b[35m' },
];

runApps(APPS);
