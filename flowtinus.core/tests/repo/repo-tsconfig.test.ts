import { expect, test } from 'bun:test';
import { REPO_TSCONFIG, SCRIPT_GLOBALS, repoTsconfig } from '../../src/index';

const FILES = {
    'acme/workspace.yaml': 'format: 1\n',
    'acme/projects/Billing Ops/project.yaml': 'id: x\n',
    'acme/projects/Billing Ops/scripts/pricing/tax.ts': 'export const t = 1;\n',
    'acme/projects/Sales/project.yaml': 'id: y\n',
    'globex/workspace.yaml': 'format: 1\n',
    'globex/projects/Ops/scripts/util.ts': 'export const u = 1;\n',
    'stray/projects/Lost/scripts/a.ts': 'export const a = 1;\n',
};

const config = (files: Record<string, string> = FILES) => JSON.parse(repoTsconfig(files)[REPO_TSCONFIG.config]!);

test('each project of each workspace is imported by its handle, from its own folder', () => {
    expect(config().compilerOptions.paths).toEqual({
        '@w/acme/billing-ops/scripts/*': ['./acme/projects/Billing Ops/scripts/*'],
        '@w/acme/sales/scripts/*': ['./acme/projects/Sales/scripts/*'],
        '@w/globex/ops/scripts/*': ['./globex/projects/Ops/scripts/*'],
    });
});

test("it checks the workspaces' scripts with the runtime's globals, and nothing else", () => {
    expect(config().include).toEqual(['acme/projects/*/scripts/**/*.ts', 'globex/projects/*/scripts/**/*.ts', REPO_TSCONFIG.globals]);
    expect(config().compilerOptions.lib).toEqual(['ESNext']);
    expect(config().compilerOptions.types).toEqual([]);
});

test("the globals are the ones a script gets in the editor's code editor", () => {
    expect(repoTsconfig(FILES)[REPO_TSCONFIG.globals]).toBe(SCRIPT_GLOBALS);
});

test('the same tree gives the same files', () => {
    expect(repoTsconfig({ ...FILES })).toEqual(repoTsconfig(FILES));
});
