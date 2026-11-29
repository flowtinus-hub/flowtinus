/*
 * `bun run vscode:install [code's options]`: builds the extension, packages it as a .vsix with vsce (never published:
 * the publisher in package.json is all it needs) and installs it with `code --install-extension <file> --force`, the
 * options given passed on to `code` (`--extensions-dir <dir>`, say). After a pull of Flowtinus, the same command updates
 * it. With no `code` on PATH it prints the .vsix and the command to install it.
 */
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE } from './build';

const PLUGIN = '@flowtinus/typescript-plugin';

const run = (cmd: string[], cwd = PACKAGE) => {
    const done = Bun.spawnSync(cmd, { cwd, stdout: 'inherit', stderr: 'inherit' });
    if (done.exitCode !== 0) {
        process.exit(done.exitCode ?? 1);
    }
};

const manifest = (await Bun.file(join(PACKAGE, 'package.json')).json()) as Record<string, unknown> & { name: string; version: string };
const plugin = (await Bun.file(join(PACKAGE, 'typescript-plugin', 'package.json')).json()) as { version: string };
const dist = join(PACKAGE, 'dist');
const vsix = join(dist, `${manifest.name}-${manifest.version}.vsix`);

run(['bun', join(PACKAGE, 'scripts', 'build.ts')]);

// vsce packs a folder whole: a staged one holds only what ships. The extension host's code and the core are bundled
// into out/; the tsserver plugin is the one dependency, which tsserver resolves from the extension's node_modules (vsce
// takes node_modules only from `npm list`, which fails on the workspace's own `workspace:*` dependencies).
const stage = join(dist, 'stage');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(PACKAGE, 'out'), join(stage, 'out'), { recursive: true });
cpSync(join(PACKAGE, 'typescript-plugin'), join(stage, 'node_modules', ...PLUGIN.split('/')), { recursive: true });
const { devDependencies: _, ...shipped } = manifest;
await Bun.write(
    join(stage, 'package.json'),
    JSON.stringify({ ...shipped, dependencies: { [PLUGIN]: plugin.version }, files: ['out/**', `node_modules/${PLUGIN}/**`] }, null, 2),
);
run(
    [
        'bun',
        join(PACKAGE, 'node_modules', '@vscode', 'vsce', 'vsce'),
        'package',
        '--allow-missing-repository',
        '--skip-license',
        '--out',
        vsix,
    ],
    stage,
);
rmSync(stage, { recursive: true, force: true });

const install = ['code', '--install-extension', vsix, '--force', ...process.argv.slice(2)];
if (Bun.which('code') === null) {
    console.log(`No \`code\` on PATH. The extension is packaged at:\n  ${vsix}\nInstall it with:\n  ${install.map(quoted).join(' ')}`);
    console.log('(or in VS Code: Extensions view, ... menu, Install from VSIX)');
    process.exit(0);
}
// `code` is a .cmd on Windows, which only a shell runs
run(process.platform === 'win32' ? ['cmd', '/c', ...install] : install);

function quoted(arg: string): string {
    return /[\s"]/.test(arg) ? `"${arg}"` : arg;
}
