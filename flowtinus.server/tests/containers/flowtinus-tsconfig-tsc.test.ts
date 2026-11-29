import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GITATTRIBUTES, workspaceToYaml } from '@flowtinus/core';

setDefaultTimeout(60_000);

// what CI and agents run on a flows repo: `flowtinus tsconfig && tsc --noEmit`, both as processes of their own
const CLI = fileURLToPath(new URL('../../../flowtinus.cli/src/bin.ts', import.meta.url));
const TSC = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');

const folders: string[] = [];

afterEach(() => {
    for (const folder of folders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
    }
});

function run(cwd: string, ...command: string[]) {
    const done = Bun.spawnSync(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
    return { code: done.exitCode, output: done.stdout.toString() + done.stderr.toString() };
}

function repoWith(sales: string): string {
    const root = mkdtempSync(join(tmpdir(), 'flowtinus-tsc-'));
    folders.push(root);
    const files = {
        '.gitattributes': GITATTRIBUTES,
        'acme/workspace.yaml': workspaceToYaml(),
        'acme/projects/Billing Ops/scripts/pricing/tax.ts': 'export const rate: number = 0.2;\n',
        'acme/projects/Sales/scripts/total.ts': sales,
    };
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    expect(run(root, 'git', 'init', '--quiet').code).toBe(0);
    return root;
}

const check = (root: string) => {
    expect(run(root, process.execPath, CLI, 'tsconfig').code).toBe(0);
    return run(root, process.execPath, TSC, '--noEmit');
};

test("tsc checks a script's @w imports, by its project's handle, and the runtime's globals", () => {
    const root = repoWith(
        "import { rate } from '@w/acme/billing-ops/scripts/pricing/tax';\n" +
            'export const total = async (n: number) => n * rate + $SECRETS.key.length + (await fetch($VARIABLES.url)).status;\n',
    );
    expect(check(root)).toEqual({ code: 0, output: '' });
});

test("tsc reports a wrong type, an import of no script and a global the runtime does not give (the DOM's)", () => {
    const root = repoWith(
        "import { rate } from '@w/acme/billing-ops/scripts/pricing/tax';\n" +
            "import { gone } from '@w/acme/sales/scripts/missing';\n" +
            'export const label: string = rate;\n' +
            'export const title = document.title + gone;\n',
    );
    const { code, output } = check(root);
    expect(code).not.toBe(0);
    expect(output).toContain("Cannot find module '@w/acme/sales/scripts/missing'");
    expect(output).toContain("Type 'number' is not assignable to type 'string'");
    expect(output).toContain("Cannot find name 'document'");
});
