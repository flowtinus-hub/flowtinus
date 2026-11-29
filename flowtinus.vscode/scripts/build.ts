// Builds the extension: out/extension.js (the extension host's code, with the core bundled in) and out/webview (the web
// editor's flow page, scripts/build-editor.ts). `bun run vscode` (scripts/dev.ts) builds the same in watch mode.
import { join } from 'node:path';
import { buildEditor } from './build-editor';

export const PACKAGE = join(import.meta.dir, '..');

/** the arguments of `bun build` for the extension host's code */
export const extensionBuild = (watch: boolean) => [
    'build',
    join(PACKAGE, 'src', 'extension.ts'),
    '--target=node',
    '--format=cjs',
    '--external=vscode',
    `--outfile=${join(PACKAGE, 'out', 'extension.js')}`,
    ...(watch ? ['--watch', '--sourcemap=inline'] : ['--minify']),
];

if (import.meta.main) {
    const built = Bun.spawnSync(['bun', ...extensionBuild(false)], { stdout: 'inherit', stderr: 'inherit' });
    if (built.exitCode !== 0) {
        process.exit(built.exitCode ?? 1);
    }
    await buildEditor();
    console.log('built flowtinus.vscode/out');
}
