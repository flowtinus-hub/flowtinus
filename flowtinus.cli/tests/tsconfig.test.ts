import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GITATTRIBUTES, SCRIPT_GLOBALS, projectToYaml, workspaceToYaml } from '@flowtinus/core';
import { main } from '../src/main';

const folders: string[] = [];

afterEach(() => {
    for (const folder of folders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
    }
});

function folderWith(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'flowtinus-cli-'));
    folders.push(root);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    return root;
}

function git(cwd: string, ...args: string[]): string {
    const done = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    if (done.exitCode !== 0) {
        throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`);
    }
    return done.stdout.toString();
}

function committed(files: Record<string, string>): string {
    const root = folderWith(files);
    git(root, 'init', '--quiet');
    git(root, 'add', '.');
    git(root, 'commit', '--quiet', '-m', 'tree');
    return root;
}

const TREE = {
    '.gitattributes': GITATTRIBUTES,
    'acme/workspace.yaml': workspaceToYaml(),
    'acme/projects/Billing Ops/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
    'acme/projects/Billing Ops/scripts/pricing/tax.ts': 'export const rate = 0.2;\n',
};

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

const WROTE = 'Wrote tsconfig.json and .flowtinus/globals.d.ts, both kept out of git by info/exclude.\n';

describe('flowtinus tsconfig', () => {
    test("writes the repository's tsconfig.json and the runtime's globals, which git does not see", async () => {
        const root = committed(TREE);
        expect(await main(['tsconfig'], root)).toEqual({ code: 0, output: WROTE });

        expect(JSON.parse(read(root, 'tsconfig.json')).compilerOptions.paths).toEqual({
            '@w/acme/billing-ops/scripts/*': ['./acme/projects/Billing Ops/scripts/*'],
        });
        expect(read(root, '.flowtinus/globals.d.ts')).toBe(SCRIPT_GLOBALS);
        expect(read(root, '.git/info/exclude')).toEndWith('\n/tsconfig.json\n/.flowtinus/globals.d.ts\n');
        expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
        expect(read(root, '.gitattributes')).toBe(GITATTRIBUTES);
        expect(existsSync(join(root, '.gitignore'))).toBe(false);
    });

    test('in a worktree, whose .git is a file, it uses the exclude file git reads', async () => {
        const clone = committed(TREE);
        const worktree = join(folderWith({}), 'work');
        git(clone, 'worktree', 'add', '--quiet', worktree);

        expect(await main(['tsconfig'], worktree)).toEqual({ code: 0, output: WROTE });
        expect(existsSync(join(worktree, 'tsconfig.json'))).toBe(true);
        expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    });

    test('from a folder inside the repository, it writes at the root', async () => {
        const root = committed(TREE);
        expect(await main(['tsconfig'], join(root, 'acme/projects'))).toEqual({ code: 0, output: WROTE });
        expect(existsSync(join(root, 'tsconfig.json'))).toBe(true);
        expect(existsSync(join(root, 'acme/projects/tsconfig.json'))).toBe(false);
    });

    test('running it again changes nothing', async () => {
        const root = committed(TREE);
        await main(['tsconfig'], root);
        const before = [read(root, 'tsconfig.json'), read(root, '.flowtinus/globals.d.ts'), read(root, '.git/info/exclude')];

        expect(await main(['tsconfig'], root)).toEqual({ code: 0, output: WROTE });
        expect([read(root, 'tsconfig.json'), read(root, '.flowtinus/globals.d.ts'), read(root, '.git/info/exclude')]).toEqual(before);
    });

    test('a project added since is in the paths of the next run', async () => {
        const root = committed(TREE);
        await main(['tsconfig'], root);
        mkdirSync(join(root, 'acme/projects/Sales'));
        writeFileSync(
            join(root, 'acme/projects/Sales/project.yaml'),
            projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' }),
        );

        await main(['tsconfig'], root);
        expect(Object.keys(JSON.parse(read(root, 'tsconfig.json')).compilerOptions.paths)).toEqual([
            '@w/acme/billing-ops/scripts/*',
            '@w/acme/sales/scripts/*',
        ]);
    });

    test('outside git, it writes the files, with no exclude file to list them in', async () => {
        const root = folderWith(TREE);
        expect(await main(['tsconfig'], root)).toEqual({ code: 0, output: 'Wrote tsconfig.json and .flowtinus/globals.d.ts.\n' });
        expect(existsSync(join(root, 'tsconfig.json'))).toBe(true);
        expect(existsSync(join(root, '.git'))).toBe(false);
    });
});

describe('flowtinus tsconfig refuses', () => {
    test('a tracked tsconfig.json, which it leaves as it is', async () => {
        const root = committed({ ...TREE, 'tsconfig.json': '{ "mine": true }\n' });
        expect(await main(['tsconfig'], root)).toEqual({
            code: 1,
            output: 'tsconfig.json is tracked by git: flowtinus tsconfig never overwrites it.\n',
        });
        expect(read(root, 'tsconfig.json')).toBe('{ "mine": true }\n');
        expect(existsSync(join(root, '.flowtinus'))).toBe(false);
        expect(read(root, '.git/info/exclude')).not.toContain('tsconfig.json');
    });

    test('a folder with no workspace', async () => {
        const root = committed({ 'readme.md': 'hi\n' });
        expect(await main(['tsconfig'], root)).toEqual({
            code: 1,
            output: '.: error: No workspace here: no folder with a workspace.yaml.\n',
        });
        expect(existsSync(join(root, 'tsconfig.json'))).toBe(false);
    });

    test('more than one folder', async () => {
        expect((await main(['tsconfig', 'a', 'b'], folderWith(TREE))).code).toBe(2);
    });
});
