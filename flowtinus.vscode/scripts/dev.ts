/*
 * `bun run vscode [path]`: builds the extension in watch mode and opens an Extension Development Host on the flows repo
 * at `path`, or with none on a sample repo made with `flowtinus new` in a scratch folder (made once, kept between runs).
 * A change to the extension's code or to the web editor builds again: reload the host's window (Developer: Reload
 * Window) to take it. Ctrl+C stops the watchers.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildEditor } from './build-editor';
import { extensionBuild, PACKAGE } from './build';

const ROOT = join(PACKAGE, '..');
const SAMPLE = join(tmpdir(), 'flowtinus-vscode-sample');

const run = (cmd: string[], cwd: string) => {
    const done = Bun.spawnSync(cmd, { cwd, stdout: 'inherit', stderr: 'inherit' });
    if (done.exitCode !== 0) {
        throw new Error(`${cmd.join(' ')} failed in ${cwd}`);
    }
};

function sampleRepo(): string {
    if (existsSync(join(SAMPLE, 'acme', 'workspace.yaml'))) {
        return SAMPLE;
    }
    mkdirSync(SAMPLE, { recursive: true });
    const flowtinus = (...args: string[]) => run(['bun', join(ROOT, 'flowtinus.cli', 'src', 'bin.ts'), 'new', ...args], SAMPLE);
    flowtinus('workspace', 'acme');
    flowtinus('project', 'acme/projects/billing');
    flowtinus('flow', 'acme/projects/billing/flows/invoice.flow.yaml');
    flowtinus('folder', 'acme/projects/billing/flows/reports');
    flowtinus('flow', 'acme/projects/billing/flows/reports/monthly.flow.yaml');
    flowtinus('script', 'acme/projects/billing/scripts/pricing.ts');
    flowtinus('connection', 'acme/connections/warehouse.yaml', '--type', 'postgresql');
    // a repository with a first commit, so that Source Control shows a flow's changes as a diff
    const git = (...args: string[]) => run(['git', '-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', ...args], SAMPLE);
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '-m', 'A sample flows repository');
    return SAMPLE;
}

const given = process.argv[2];
const folder = given === undefined ? sampleRepo() : resolve(given);

const extension = Bun.spawn(['bun', ...extensionBuild(true)], { stdout: 'inherit', stderr: 'inherit' });
const watcher = (await buildEditor({ watch: true })) as {
    on(event: 'event', listener: (event: { code: string; error?: unknown }) => void): void;
};
await new Promise<void>(done =>
    watcher.on('event', event => {
        if (event.code === 'END') {
            done();
        } else if (event.code === 'ERROR') {
            console.error(event.error);
        }
    }),
);
while (!existsSync(join(PACKAGE, 'out', 'extension.js'))) {
    await Bun.sleep(100);
}

// `code` is a .cmd on Windows, which only a shell runs
const code = ['code', `--extensionDevelopmentPath=${PACKAGE}`, folder];
Bun.spawn(process.platform === 'win32' ? ['cmd', '/c', ...code] : code, { stdout: 'inherit', stderr: 'inherit' });
console.log(`Extension Development Host on ${folder}: the extension builds again on each change (reload its window to take it).`);
await extension.exited;
