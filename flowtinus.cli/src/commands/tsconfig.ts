import { resolve } from 'node:path';
import { REPO_TSCONFIG } from '@flowtinus/core';
import { writeRepoTsconfig } from '@flowtinus/core/disk';
import { NO_WORKSPACE, parseCommandArgs, usageError, type Command } from '../command';

const USAGE = "Usage: flowtinus tsconfig [dir]\n  dir: the repository's root, the current folder by default";

const REFUSED = {
    'no workspace': `${NO_WORKSPACE.path}: error: ${NO_WORKSPACE.message}`,
    tracked: `${REPO_TSCONFIG.config} is tracked by git: flowtinus tsconfig never overwrites it.`,
};

export const run: Command = async (args, cwd) => {
    const parsed = parseCommandArgs(args, {});
    if ('error' in parsed) {
        return usageError(parsed.error, USAGE);
    }
    if (parsed.positionals.length > 1) {
        return usageError('tsconfig takes one folder at most.', USAGE);
    }
    const written = writeRepoTsconfig(resolve(cwd, parsed.positionals[0] ?? '.'));
    if (!written.ok) {
        return { code: 1, output: `${REFUSED[written.refused]}\n` };
    }
    const excluded = written.excluded ? ', both kept out of git by info/exclude' : '';
    return { code: 0, output: `Wrote ${REPO_TSCONFIG.config} and ${REPO_TSCONFIG.globals}${excluded}.\n` };
};
