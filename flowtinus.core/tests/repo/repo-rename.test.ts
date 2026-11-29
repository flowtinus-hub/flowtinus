import { describe, expect, test } from 'bun:test';
import { applyReplacements, repoFlowToYaml, repoRename, WORKSPACE_RENAME_REFUSED, workspaceToYaml, type FlowFile, type FlowFileNode, type RepoRename } from '../../src/index';

const at = (x: number) => ({ x, y: 0 });

const flowText = (nodes: FlowFileNode[]) =>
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
            edges: [],
        } satisfies FlowFile,
        { schedules: [], webhooks: [] },
    );

const invoker = (id: string, fn: string, functionPath?: { value: string; expression: boolean }): FlowFileNode => ({
    id,
    type: 'script',
    position: at(100),
    config: { function: fn, ...(functionPath ? { functionPath } : {}), arguments: [] },
});

const typescript = (id: string, code: string): FlowFileNode => ({ id, type: 'typescript', position: at(200), config: { code } });

const FLOW = 'acme/projects/Billing/flows/Invoice.flow.yaml';
const SCRIPTS = 'acme/projects/Billing/scripts';

const base = (files: Record<string, string>) => ({
    'acme/workspace.yaml': workspaceToYaml(),
    'acme/projects/Billing/project.yaml': 'id: 00000000-0000-4000-8000-00000000b001\n',
    ...files,
});

function rewritten(files: Record<string, string>, result: RepoRename): Record<string, string> {
    if (!result.ok) {
        throw new Error(result.error);
    }
    return Object.fromEntries(result.edits.map(e => [e.path, applyReplacements(files[e.path]!, e.replacements)]));
}

describe('renaming a script', () => {
    test('rewrites the literal paths that name it, in flows and in scripts, and only those', () => {
        const files = base({
            [FLOW]: flowText([
                invoker('call', '@w/acme/billing/scripts/pricing/tax#total'),
                invoker('other', '@w/acme/billing/scripts/pricing/taxes#total'),
                typescript(
                    'ts',
                    "import { total } from '@w/acme/billing/scripts/pricing/tax';\nasync function process($input: Data) {\n  return $input;\n}\n",
                ),
            ]),
            [`${SCRIPTS}/pricing/tax.ts`]: 'export function total() {\n  return 1;\n}\n',
            [`${SCRIPTS}/pricing/taxes.ts`]: 'export const x = 1;\n',
            [`${SCRIPTS}/invoice.ts`]:
                "// totals\nimport { total } from '@w/acme/billing/scripts/pricing/tax';\nexport const y = total();\n",
        });
        const result = repoRename(files, `${SCRIPTS}/pricing/tax.ts`, `${SCRIPTS}/pricing/vat.ts`);

        expect(result).toMatchObject({
            ok: true,
            made: false,
            moves: [{ from: `${SCRIPTS}/pricing/tax.ts`, to: `${SCRIPTS}/pricing/vat.ts` }],
            warnings: [],
        });
        const after = rewritten(files, result);
        expect(Object.keys(after).sort()).toEqual([FLOW, `${SCRIPTS}/invoice.ts`]);
        expect(after[`${SCRIPTS}/invoice.ts`]).toBe(
            "// totals\nimport { total } from '@w/acme/billing/scripts/pricing/vat';\nexport const y = total();\n",
        );
        expect(after[FLOW]).toBe(
            flowText([
                invoker('call', '@w/acme/billing/scripts/pricing/vat#total'),
                invoker('other', '@w/acme/billing/scripts/pricing/taxes#total'),
                typescript(
                    'ts',
                    "import { total } from '@w/acme/billing/scripts/pricing/vat';\nasync function process($input: Data) {\n  return $input;\n}\n",
                ),
            ]),
        );
    });

    test('keeps the rest of a flow file written by hand as it is: its order, its quotes and its comments', () => {
        const text = `# billing
id: 00000000-0000-4000-8000-00000000f001
nodes:
  - type: script # the call
    id: call
    position: { x: 0, y: 0 }
    config:
      function: "@w/acme/billing/scripts/pricing/tax#total"
      arguments: []
  - id: start
    type: start
    position: { x: 0, y: 0 }
    config: {}
edges: []
version: 1
`;
        const files = base({ [FLOW]: text, [`${SCRIPTS}/pricing/tax.ts`]: 'export const total = 1;\n' });
        const after = rewritten(files, repoRename(files, `${SCRIPTS}/pricing/tax.ts`, `${SCRIPTS}/vat.ts`));
        expect(after[FLOW]).toBe(text.replace('pricing/tax#', 'vat#'));
    });
});

describe('renaming a script folder', () => {
    test('rewrites the paths of every script inside it, and not those of a script next to it with its name', () => {
        const files = base({
            [FLOW]: flowText([
                invoker('call', '@w/acme/billing/scripts/pricing/tax#total'),
                invoker('beside', '@w/acme/billing/scripts/pricing#total'),
            ]),
            [`${SCRIPTS}/pricing.ts`]: 'export const total = 1;\n',
            [`${SCRIPTS}/pricing/tax.ts`]: "import { total as t } from '@w/acme/billing/scripts/pricing';\nexport const total = t;\n",
            [`${SCRIPTS}/pricing/eu/vat.ts`]: "import { total } from '@w/acme/billing/scripts/pricing/tax';\nexport const vat = total;\n",
        });
        const result = repoRename(files, `${SCRIPTS}/pricing`, `${SCRIPTS}/prices`);

        expect(result).toMatchObject({
            ok: true,
            moves: [
                { from: `${SCRIPTS}/pricing/tax.ts`, to: `${SCRIPTS}/prices/tax.ts` },
                { from: `${SCRIPTS}/pricing/eu/vat.ts`, to: `${SCRIPTS}/prices/eu/vat.ts` },
            ],
        });
        const after = rewritten(files, result);
        expect(Object.keys(after).sort()).toEqual([FLOW, `${SCRIPTS}/pricing/eu/vat.ts`]);
        expect(after[`${SCRIPTS}/pricing/eu/vat.ts`]).toContain("from '@w/acme/billing/scripts/prices/tax';");
        expect(after[FLOW]).toBe(
            flowText([
                invoker('call', '@w/acme/billing/scripts/prices/tax#total'),
                invoker('beside', '@w/acme/billing/scripts/pricing#total'),
            ]),
        );
    });
});

describe('renaming a project', () => {
    test('rewrites every import path into it, from its own files and from other projects', () => {
        const files = base({
            [FLOW]: flowText([invoker('call', '@w/acme/billing/scripts/tax#total')]),
            [`${SCRIPTS}/tax.ts`]: "import { r } from '@w/acme/billing/scripts/rates';\nexport const total = r;\n",
            [`${SCRIPTS}/rates.ts`]: 'export const r = 1;\n',
            'acme/projects/Sales/project.yaml': 'id: 00000000-0000-4000-8000-00000000b002\n',
            'acme/projects/Sales/scripts/order.ts': "import { total } from '@w/acme/billing/scripts/tax';\nexport const o = total;\n",
        });
        const result = repoRename(files, 'acme/projects/Billing', 'acme/projects/Invoicing');

        expect(result).toMatchObject({ ok: true, warnings: [] });
        const after = rewritten(files, result);
        expect(Object.keys(after).sort()).toEqual([FLOW, `${SCRIPTS}/tax.ts`, 'acme/projects/Sales/scripts/order.ts']);
        expect(after[FLOW]).toBe(flowText([invoker('call', '@w/acme/invoicing/scripts/tax#total')]));
        expect(after[`${SCRIPTS}/tax.ts`]).toContain("from '@w/acme/invoicing/scripts/rates';");
        expect(after['acme/projects/Sales/scripts/order.ts']).toContain("from '@w/acme/invoicing/scripts/tax';");
    });

    test('whose handle stays the same changes no other file', () => {
        const files = base({ [`${SCRIPTS}/tax.ts`]: "import { r } from '@w/acme/billing/scripts/rates';\n" });
        expect(repoRename(files, 'acme/projects/Billing', 'acme/projects/billing')).toMatchObject({ ok: true, edits: [], warnings: [] });
    });
});

describe('a dynamic script path', () => {
    const dynamic = (value: string) => invoker('call', '$dynamic', { value, expression: true });

    test('is never rewritten: a warning names each string literal where it and the old location are prefixes of one another', () => {
        const files = base({
            [FLOW]: flowText([
                dynamic("'@w/acme/billing/scripts/pricing/' + $country + '#total'"),
                { ...dynamic("'@w/acme/billing/scripts/pricing/tax/' + $name"), id: 'deeper' },
                { ...dynamic("'@w/acme/billing/scripts/other/' + $name"), id: 'elsewhere' },
            ]),
            [`${SCRIPTS}/pricing/tax.ts`]: 'export const total = 1;\n',
            [`${SCRIPTS}/invoice.ts`]:
                "import { a } from '@w/acme/billing/scripts/pricing/tax';\nconst m = await import('@w/acme/billing/' + name);\n",
        });
        const result = repoRename(files, `${SCRIPTS}/pricing/tax.ts`, `${SCRIPTS}/pricing/vat.ts`);
        if (!result.ok) {
            throw new Error(result.error);
        }
        const old = '@w/acme/billing/scripts/pricing/tax';
        const warning = (who: string, literal: string) =>
            `${who} has the text "${literal}", which may be part of a script path to ${old}: a dynamic path is not rewritten, check it.`;
        expect(result.warnings.map(w => [w.path, w.message])).toEqual([
            [FLOW, warning('Node "call"', '@w/acme/billing/scripts/pricing/')],
            [FLOW, warning('Node "deeper"', '@w/acme/billing/scripts/pricing/tax/')],
            [`${SCRIPTS}/invoice.ts`, warning('It', '@w/acme/billing/')],
        ]);
        expect(result.warnings[2]!.line).toBe(2);
        expect(rewritten(files, result)[FLOW]).toBeUndefined();
    });

    test('is compared by path segment, from its workspace on: a literal that only shares letters or names no workspace is no warning', () => {
        const files = base({
            [FLOW]: flowText([
                dynamic("'@w' + $path"),
                { ...dynamic("'@w/acme/billing/scripts/ab' + $suffix"), id: 'longer' },
                { ...dynamic("'@w/acme/billing/scripts/a#' + $name"), id: 'named' },
            ]),
            [`${SCRIPTS}/a.ts`]: 'export const total = 1;\n',
            [`${SCRIPTS}/ab.ts`]: 'export const total = 1;\n',
        });
        const result = repoRename(files, `${SCRIPTS}/a.ts`, `${SCRIPTS}/b.ts`);
        if (!result.ok) {
            throw new Error(result.error);
        }
        expect(result.warnings.map(w => w.message)).toEqual([
            'Node "named" has the text "@w/acme/billing/scripts/a#", which may be part of a script path to @w/acme/billing/scripts/a: a dynamic path is not rewritten, check it.',
        ]);
    });

    test('given as a fixed value is a literal path, and is rewritten', () => {
        const files = base({
            [FLOW]: flowText([invoker('call', '$dynamic', { value: '@w/acme/billing/scripts/tax#total', expression: false })]),
            [`${SCRIPTS}/tax.ts`]: 'export const total = 1;\n',
        });
        const after = rewritten(files, repoRename(files, `${SCRIPTS}/tax.ts`, `${SCRIPTS}/vat.ts`));
        expect(after[FLOW]).toBe(
            flowText([invoker('call', '$dynamic', { value: '@w/acme/billing/scripts/vat#total', expression: false })]),
        );
    });
});

describe('what a rename never rewrites', () => {
    test('a flow rename changes no other file, since flows are named by id', () => {
        const files = base({
            [FLOW]: flowText([invoker('call', '@w/acme/billing/scripts/tax#total')]),
            'acme/projects/Billing/flows/Other.flow.yaml': flowText([
                { id: 'f', type: 'flow', position: at(1), config: { flowId: '00000000-0000-4000-8000-00000000f001' } },
            ]),
            [`${SCRIPTS}/tax.ts`]: 'export const total = 1;\n',
        });
        expect(repoRename(files, FLOW, 'acme/projects/Billing/flows/Done/Invoice paid.flow.yaml')).toEqual({
            ok: true,
            made: false,
            moves: [{ from: FLOW, to: 'acme/projects/Billing/flows/Done/Invoice paid.flow.yaml' }],
            edits: [],
            warnings: [],
        });
    });

    test('a flow file that is not valid YAML is not read: a warning says its script paths were not checked', () => {
        const broken = 'acme/projects/Billing/flows/Broken.flow.yaml';
        const files = base({
            [broken]: "nodes:\n  - config: { function: '@w/acme/billing/scripts/tax#total'\n",
            [`${SCRIPTS}/tax.ts`]: 'export const total = 1;\n',
        });
        const result = repoRename(files, `${SCRIPTS}/tax.ts`, `${SCRIPTS}/vat.ts`);
        expect(result).toMatchObject({
            ok: true,
            edits: [],
            warnings: [{ path: broken, message: 'It is not valid YAML, so its script paths were not checked: check them.' }],
        });
    });

    test('a workspace folder is refused, whether the rename is to be made or was made', () => {
        const files = base({ [`${SCRIPTS}/tax.ts`]: 'export const total = 1;\n' });
        expect(repoRename(files, 'acme', 'globex')).toEqual({ ok: false, error: WORKSPACE_RENAME_REFUSED });
        expect(repoRename(files, 'old', 'acme')).toEqual({ ok: false, error: WORKSPACE_RENAME_REFUSED });
    });

    test('a move to another workspace, onto an existing path, or of nothing is refused', () => {
        const files = base({ [`${SCRIPTS}/tax.ts`]: '', [`${SCRIPTS}/vat.ts`]: '' });
        expect(repoRename(files, `${SCRIPTS}/tax.ts`, 'globex/projects/Billing/scripts/tax.ts')).toMatchObject({ ok: false });
        expect(repoRename(files, `${SCRIPTS}/tax.ts`, `${SCRIPTS}/vat.ts`)).toEqual({
            ok: false,
            error: `${SCRIPTS}/vat.ts already exists.`,
        });
        expect(repoRename(files, `${SCRIPTS}/gone.ts`, `${SCRIPTS}/new.ts`)).toEqual({
            ok: false,
            error: `There is nothing at ${SCRIPTS}/gone.ts.`,
        });
    });
});

describe('a rename already made', () => {
    test('(the old path gone, the new one there) rewrites only the references, in the files as they are now', () => {
        const files = base({
            [FLOW]: flowText([invoker('call', '@w/acme/billing/scripts/pricing/tax#total')]),
            [`${SCRIPTS}/prices/tax.ts`]: 'export const total = 1;\n',
            [`${SCRIPTS}/prices/eu.ts`]: "import { total } from '@w/acme/billing/scripts/pricing/tax';\n",
        });
        const result = repoRename(files, `${SCRIPTS}/pricing`, `${SCRIPTS}/prices`);

        expect(result).toMatchObject({ ok: true, made: true, moves: [] });
        const after = rewritten(files, result);
        expect(Object.keys(after).sort()).toEqual([FLOW, `${SCRIPTS}/prices/eu.ts`]);
        expect(after[`${SCRIPTS}/prices/eu.ts`]).toBe("import { total } from '@w/acme/billing/scripts/prices/tax';\n");
    });
});

test('a path with escapes in a flow file written by hand is written again whole', () => {
    const text = `id: 00000000-0000-4000-8000-00000000f001
version: 1
nodes:
  - id: ts
    type: typescript
    position: { x: 0, y: 0 }
    config:
      code: "import { a } from \\"@w/acme/billing/scripts/tax\\";\\nconst b = 1;\\n"
edges: []
`;
    const files = base({ [FLOW]: text, [`${SCRIPTS}/tax.ts`]: '' });
    const after = rewritten(files, repoRename(files, `${SCRIPTS}/tax.ts`, `${SCRIPTS}/vat.ts`));
    expect(after[FLOW]).toBe(text.replace('scripts/tax\\"', 'scripts/vat\\"'));
});
