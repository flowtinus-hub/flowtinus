import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { applyReplacements, nameKey, repoRename } from '@flowtinus/core';
import { gitOutput, readRepository, slashed } from '@flowtinus/core/disk';
import { parseCommandArgs, plural, report, usageError, type Command } from '../command';

const USAGE =
    'Usage: flowtinus mv <from> <to> [--dry-run]\n' +
    '  renames a file or a folder of the repository and rewrites the script paths that name it;\n' +
    '  with <from> gone and <to> there (a rename already made), it only rewrites them';

// git misses a rename only in case on a disk that ignores case: git mv makes it reach the index
function move(root: string, from: string, to: string): void {
    if (nameKey(from) === nameKey(to) && gitOutput(root, ['mv', '--', from, to]).ok) {
        return;
    }
    mkdirSync(dirname(join(root, to)), { recursive: true });
    renameSync(join(root, from), join(root, to));
}

export const run: Command = async (args, cwd) => {
    const parsed = parseCommandArgs(args, { 'dry-run': { type: 'boolean' } });
    if ('error' in parsed) {
        return usageError(parsed.error, USAGE);
    }
    if (parsed.positionals.length !== 2) {
        return usageError('mv takes two paths: <from> and <to>.', USAGE);
    }
    const dryRun = parsed.values['dry-run'] === true;
    const { root, files } = readRepository(cwd);
    const [from, to] = parsed.positionals.map(path => slashed(relative(root, resolve(cwd, path)))) as [string, string];
    if ([from, to].some(path => path === '..' || path.startsWith('../') || /^[A-Za-z]:/.test(path))) {
        return { code: 1, output: `error: ${from} and ${to} must both be inside the repository at ${root}.\n` };
    }
    const result = repoRename(files, from, to);
    if (!result.ok) {
        return { code: 1, output: `error: ${result.error}\n` };
    }
    const renamed = new Map(result.moves.map(m => [m.from, m.to]));
    const lines = [
        ...result.edits.map(
            e =>
                `${renamed.get(e.path) ?? e.path}: ${dryRun ? 'would rewrite' : 'rewrote'} ${plural(e.replacements.length, 'script path')}`,
        ),
        ...result.warnings.map(w => `${renamed.get(w.path) ?? w.path}${w.line === undefined ? '' : `:${w.line}`}: warning: ${w.message}`),
    ];
    const rewritten = plural(result.edits.length, 'file');
    if (dryRun) {
        const count = result.made
            ? `${to} is already renamed: would rewrite ${rewritten}.`
            : `Would rename ${from} to ${to} and rewrite ${rewritten}.`;
        return report(0, lines, count);
    }
    for (const { path, replacements } of result.edits) {
        writeFileSync(join(root, path), applyReplacements(files[path]!, replacements));
    }
    if (!result.made) {
        move(root, from, to);
    }
    return report(
        0,
        lines,
        result.made ? `${to} is already renamed: rewrote ${rewritten}.` : `Renamed ${from} to ${to} and rewrote ${rewritten}.`,
    );
};
