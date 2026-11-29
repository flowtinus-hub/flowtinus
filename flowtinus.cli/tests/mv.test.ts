import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GITATTRIBUTES, WORKSPACE_RENAME_REFUSED, projectToYaml, repoFlowToYaml, workspaceToYaml, type FlowFileNode } from '@flowtinus/core';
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

const at = (x: number) => ({ x, y: 0 });

const flowWith = (nodes: FlowFileNode[]) =>
    repoFlowToYaml(
        {
            version: 1,
            id: '00000000-0000-4000-8000-00000000f001',
            name: '',
            nodes: [
                { id: 'start', type: 'start', position: at(0), config: {} },
                ...nodes,
                { id: 'end', type: 'end', position: at(900), config: {} },
            ],
            edges: [
                { source: 'start', sourcePort: 'out-0', target: nodes[0]!.id, targetPort: 'in-0' },
                { source: nodes.at(-1)!.id, sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
            ],
        },
        { schedules: [], webhooks: [] },
    );

const call = (fn: string): FlowFileNode => ({ id: 'call', type: 'script', position: at(100), config: { function: fn, arguments: [] } });

const S = 'acme/projects/Billing/scripts';
const FLOW = 'acme/projects/Billing/flows/Invoice.flow.yaml';

const TREE = {
    '.gitattributes': GITATTRIBUTES,
    'acme/workspace.yaml': workspaceToYaml(),
    'acme/projects/Billing/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
    [`${S}/pricing/tax.ts`]: 'export function total() {\n  return 1;\n}\n',
    [`${S}/invoice.ts`]: "import { total } from '@w/acme/billing/scripts/pricing/tax';\nexport const y = total();\n",
    [FLOW]: flowWith([call('@w/acme/billing/scripts/pricing/tax#total')]),
};

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

const validates = async (root: string) => expect(await main(['validate'], root)).toEqual({ code: 0, output: 'No errors, no warnings.\n' });

describe('flowtinus mv', () => {
    test('renames a script folder and rewrites what names it, leaving a tree that validates', async () => {
        const root = folderWith(TREE);
        await validates(root);

        expect(await main(['mv', `${S}/pricing`, `${S}/prices`], root)).toEqual({
            code: 0,
            output: [
                `${FLOW}: rewrote 1 script path`,
                `${S}/invoice.ts: rewrote 1 script path`,
                `Renamed ${S}/pricing to ${S}/prices and rewrote 2 files.`,
                '',
            ].join('\n'),
        });
        expect(existsSync(join(root, `${S}/pricing`))).toBe(false);
        expect(read(root, `${S}/prices/tax.ts`)).toBe(TREE[`${S}/pricing/tax.ts`]);
        expect(read(root, FLOW)).toBe(flowWith([call('@w/acme/billing/scripts/prices/tax#total')]));
        await validates(root);
    });

    test('--dry-run lists what it would rewrite, and changes nothing', async () => {
        const root = folderWith(TREE);
        expect(await main(['mv', `${S}/pricing/tax.ts`, `${S}/vat.ts`, '--dry-run'], root)).toEqual({
            code: 0,
            output: [
                `${FLOW}: would rewrite 1 script path`,
                `${S}/invoice.ts: would rewrite 1 script path`,
                `Would rename ${S}/pricing/tax.ts to ${S}/vat.ts and rewrite 2 files.`,
                '',
            ].join('\n'),
        });
        expect(read(root, FLOW)).toBe(TREE[FLOW]);
        expect(existsSync(join(root, `${S}/vat.ts`))).toBe(false);
    });

    test('fixes the references of a rename already made by another tool', async () => {
        const root = folderWith(TREE);
        renameSync(join(root, 'acme/projects/Billing'), join(root, 'acme/projects/Invoicing'));
        expect((await main(['validate'], root)).code).toBe(1);

        expect(await main(['mv', 'acme/projects/Billing', 'acme/projects/Invoicing'], root)).toMatchObject({ code: 0 });
        expect(read(root, 'acme/projects/Invoicing/flows/Invoice.flow.yaml')).toBe(
            flowWith([call('@w/acme/invoicing/scripts/pricing/tax#total')]),
        );
        await validates(root);
    });

    test('prints a warning for each dynamic path it cannot rewrite', async () => {
        const root = folderWith({
            ...TREE,
            [`${S}/load.ts`]: "export const m = (n: string) => import('@w/acme/billing/scripts/pricing/' + n);\n",
        });
        const { code, output } = await main(['mv', `${S}/pricing/tax.ts`, `${S}/vat.ts`], root);
        expect(code).toBe(0);
        expect(output).toContain(
            `${S}/load.ts:1: warning: It has the text "@w/acme/billing/scripts/pricing/", which may be part of a script path to @w/acme/billing/scripts/pricing/tax: a dynamic path is not rewritten, check it.\n`,
        );
    });

    test('refuses a workspace folder, and changes nothing', async () => {
        const root = folderWith(TREE);
        expect(await main(['mv', 'acme', 'globex'], root)).toEqual({ code: 1, output: `error: ${WORKSPACE_RENAME_REFUSED}\n` });
        expect(existsSync(join(root, 'acme/workspace.yaml'))).toBe(true);
    });

    test('takes two paths', async () => {
        expect(await main(['mv', 'one'], folderWith(TREE))).toMatchObject({ code: 2 });
    });

    test('makes a case-only rename through git, so that git sees it on a disk that ignores case too', async () => {
        const root = committed(TREE);
        expect(await main(['mv', `${S}/pricing/tax.ts`, `${S}/pricing/Tax.ts`], root)).toMatchObject({ code: 0 });
        expect(git(root, 'ls-files', S).split('\n')).toContain(`${S}/pricing/Tax.ts`);
        expect(read(root, `${S}/invoice.ts`)).toContain("from '@w/acme/billing/scripts/pricing/Tax';");
        await validates(root);
    });
});
