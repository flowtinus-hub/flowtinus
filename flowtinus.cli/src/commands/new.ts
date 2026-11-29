import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { CONNECTION_TYPES, isConnectionType, isNewKind, NEW_KINDS, newRepoFile, newRepoFiles, type NewRequest } from '@flowtinus/core';
import { parseCommandArgs, usageError, type Command, type CommandResult } from '../command';
import { readRepository, slashed } from '@flowtinus/core/disk';

const USAGE =
    'Usage: flowtinus new workspace <dir> | new project <dir> | new flow <path> | new folder <dir> | new script <path>' +
    ' | new connection <path> --type <type>';

const KINDS = `${NEW_KINDS.slice(0, -1).join(', ')} or ${NEW_KINDS.at(-1)}`;

function parseRequest(args: string[]): NewRequest | CommandResult {
    const parsed = parseCommandArgs(args, { type: { type: 'string' } });
    if ('error' in parsed) {
        return usageError(parsed.error, USAGE);
    }
    const [kind, path, ...extra] = parsed.positionals;
    if (kind === undefined || !isNewKind(kind)) {
        return usageError(kind === undefined ? `Which kind: ${KINDS}?` : `Unknown kind "${kind}": ${KINDS}.`, USAGE);
    }
    if (path === undefined || extra.length > 0) {
        return usageError(`new ${kind} takes one path.`, USAGE);
    }
    const { type } = parsed.values;
    if (kind !== 'connection') {
        return type === undefined ? { kind, path } : usageError('--type is for a connection only.', USAGE);
    }
    if (type === undefined) {
        return usageError('A connection needs --type <type>.', USAGE);
    }
    if (!isConnectionType(type)) {
        return usageError(`Unknown connection type "${type}". The types: ${CONNECTION_TYPES.map(t => t.type).join(', ')}.`, USAGE);
    }
    return { kind, path, type };
}

function workspaceAbove(folder: string): string | undefined {
    for (let at = folder; ; at = dirname(at)) {
        if (existsSync(join(at, 'workspace.yaml'))) {
            return at;
        }
        if (dirname(at) === at) {
            return undefined;
        }
    }
}

export const run: Command = async (args, cwd) => {
    const request = parseRequest(args);
    if (!('kind' in request)) {
        return request;
    }
    const given = resolve(cwd, normalize(request.path));
    const file = resolve(cwd, newRepoFile({ kind: request.kind, path: normalize(request.path) }));
    const shown = (path: string) => slashed(relative(cwd, path));
    // a folder is there as soon as it is, a .gitkeep or not
    if (existsSync(request.kind === 'folder' ? given : file)) {
        return { code: 1, output: `${shown(request.kind === 'folder' ? given : file)} is already there.\n` };
    }
    // a workspace inside another is in that one's repository, where the core refuses it
    const workspace = request.kind === 'workspace' ? (workspaceAbove(dirname(given)) ?? given) : workspaceAbove(dirname(file));
    if (workspace === undefined) {
        return { code: 1, output: `${shown(file)} is in no workspace: no folder above it has a workspace.yaml.\n` };
    }
    const repository = existsSync(dirname(workspace)) ? readRepository(dirname(workspace)) : { root: dirname(workspace), files: {} };
    const inRepo = slashed(relative(repository.root, given));
    // git spells the top level its own way (a drive letter's case, a short name): the paths shown keep the cwd's
    const top = resolve(given, ...inRepo.split('/').map(() => '..'));
    const result = newRepoFiles({ ...request, path: inRepo }, repository.files);
    if (!result.ok) {
        const output =
            result.reason === 'there'
                ? `${shown(file)} is already there.\n`
                : result.reason === 'misplaced'
                  ? `${shown(file)} is not where a ${request.kind} lives: ${result.where}.\n`
                  : result.issues.map(i => `${shown(join(top, i.path))}: error: ${i.message}\n`).join('');
        return { code: 1, output };
    }
    const made = Object.entries(result.files).map(([path, text]) => {
        const target = join(top, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text, { flag: 'wx' });
        return `Created ${shown(target)}.\n`;
    });
    return { code: 0, output: made.join('') };
};
