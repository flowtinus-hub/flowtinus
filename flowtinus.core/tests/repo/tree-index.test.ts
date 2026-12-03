import { describe, expect, test } from 'bun:test';
import { GITATTRIBUTES, connectionToYaml, projectToYaml, repoFlowToYaml, treeIndex, validateWorkspaceTree, workspaceToYaml, type FlowFile, type FlowFileNode } from '../../src/index';

const at = (x: number) => ({ x, y: 0 });

const flow = (id: string, nodes: FlowFileNode[] = []): FlowFile => ({
    version: 1,
    id,
    name: '',
    nodes: [
        { id: 'start', type: 'start', position: at(0), config: {} },
        ...nodes,
        { id: 'end', type: 'end', position: at(900), config: {} },
    ],
    edges: [
        { source: 'start', sourcePort: 'out-0', target: nodes[0]?.id ?? 'end', targetPort: 'in-0' },
        ...nodes.map((n, i) => ({ source: n.id, sourcePort: 'out-0', target: nodes[i + 1]?.id ?? 'end', targetPort: 'in-0' })),
    ],
});

const NOTIFY_ID = '00000000-0000-4000-8000-00000000f002';

const LOAD_ORDERS = flow('00000000-0000-4000-8000-00000000f001', [
    { id: 'read', type: 'sqlserver', position: at(100), config: { connection: '00000000-0000-4000-8000-00000000c001', query: 'SELECT 1' } },
    {
        id: 'ts',
        type: 'typescript',
        position: at(200),
        config: {
            code: "import { total } from '@w/acme/sales/scripts/lib/totals';\nasync function process($input: Data) {\n  return $input;\n}\n",
        },
    },
    { id: 'call', type: 'flow', position: at(300), config: { flowId: NOTIFY_ID } },
]);

const NOTIFY = flow(NOTIFY_ID, [{ id: 'log', type: 'log', position: at(100), config: { message: 'done' } }]);

const W = 'acme';
const LOAD_ORDERS_PATH = 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml';
const NOTIFY_PATH = 'acme/projects/Sales/flows/Notify.flow.yaml';
const TOTALS_PATH = 'acme/projects/Sales/scripts/lib/totals.ts';
const HERE = { connections: ['00000000-0000-4000-8000-00000000c001'], secrets: [], variables: [] };

const validTree = (): Record<string, string> => ({
    '.gitattributes': GITATTRIBUTES,
    'acme/workspace.yaml': workspaceToYaml(),
    'acme/connections/Warehouse.yaml': connectionToYaml({ id: '00000000-0000-4000-8000-00000000c001', type: 'sqlserver' }),
    'acme/projects/Sales/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
    [LOAD_ORDERS_PATH]: repoFlowToYaml(LOAD_ORDERS),
    [NOTIFY_PATH]: repoFlowToYaml(NOTIFY),
    [TOTALS_PATH]: 'export const total = 1;\n',
    'other/workspace.yaml': 'format: 9\n',
});

const tree = (files: Record<string, string>) => ({ workspace: W, files, environment: HERE });

describe('an index of the tree, which validates incrementally', () => {
    test('built from a tree in one call, it gives the issues of a full validation', () => {
        const files = { ...validTree(), [TOTALS_PATH]: "import { x } from '@w/acme/sales/scripts/missing';\n" };
        expect(treeIndex(tree(files)).issues()).toEqual({
            errors: [
                { path: TOTALS_PATH, message: 'It imports the script "@w/acme/sales/scripts/missing", which is not in the workspace.' },
            ],
            warnings: [],
        });
        expect(treeIndex(tree(validTree())).issues()).toEqual({ errors: [], warnings: [] });
    });

    test('changing a file re-reads its facts: the files that refer to it follow', () => {
        const index = treeIndex(tree(validTree()));
        index.change(NOTIFY_PATH, repoFlowToYaml({ ...NOTIFY, id: '00000000-0000-4000-8000-00000000f009' }));
        expect(index.issues().errors).toEqual([
            { path: LOAD_ORDERS_PATH, message: `Node "call" calls the flow "${NOTIFY_ID}", which is not in the workspace.` },
        ]);
        index.change(NOTIFY_PATH, repoFlowToYaml(NOTIFY));
        expect(index.issues()).toEqual({ errors: [], warnings: [] });
    });

    test('adding a file gives its own issues and the cross-file ones', () => {
        const index = treeIndex(tree(validTree()));
        index.change('acme/projects/Sales/flows/Copy.flow.yaml', repoFlowToYaml(NOTIFY));
        expect(index.issues().errors).toEqual([
            { path: 'acme/projects/Sales/flows/Copy.flow.yaml', message: `The id "${NOTIFY_ID}" is also in ${NOTIFY_PATH}.` },
        ]);
        index.change('acme/projects/Sales/notes.txt', '');
        expect(index.issues().warnings).toEqual([
            { path: 'acme/projects/Sales/notes.txt', message: 'It is not part of the repository format: it is left out.' },
        ]);
    });

    test('removing a file drops its issues and its facts', () => {
        const index = treeIndex(tree({ ...validTree(), 'acme/projects/Sales/notes.txt': '' }));
        index.remove('acme/projects/Sales/notes.txt');
        index.remove(TOTALS_PATH);
        expect(index.issues()).toEqual({
            errors: [
                {
                    path: LOAD_ORDERS_PATH,
                    message: 'Node "ts" uses the script "@w/acme/sales/scripts/lib/totals", which is not in the workspace.',
                },
            ],
            warnings: [],
        });
        index.remove('acme/workspace.yaml');
        index.remove('.gitattributes');
        expect(index.issues()).toEqual({
            errors: [
                { path: 'acme/workspace.yaml', message: 'The workspace has no workspace.yaml.' },
                {
                    path: LOAD_ORDERS_PATH,
                    message: 'Node "ts" uses the script "@w/acme/sales/scripts/lib/totals", which is not in the workspace.',
                },
            ],
            warnings: [
                { path: '.gitattributes', message: 'The repository has no .gitattributes: a clone on Windows may get CRLF line endings.' },
            ],
        });
    });

    test('a file of another workspace is left out', () => {
        const index = treeIndex(tree(validTree()));
        index.change('other/projects/X/notes.txt', '');
        index.remove('other/workspace.yaml');
        expect(index.issues()).toEqual({ errors: [], warnings: [] });
    });

    test('after any sequence of changes, its issues are those of a full validation of the resulting tree', () => {
        const steps: [string, string | undefined][] = [
            ['acme/projects/Sales/flows/A copy.flow.yaml', repoFlowToYaml(NOTIFY)],
            [TOTALS_PATH, undefined],
            ['acme/projects/sales/scripts/lib/totals.ts', 'export const total = 2;\n'],
            ['acme/projects/Billing/flows/Bill.flow.yaml', repoFlowToYaml(LOAD_ORDERS)],
            [NOTIFY_PATH, undefined],
            [LOAD_ORDERS_PATH, 'nodes: [\n'],
            [TOTALS_PATH, "import { t } from '@w/acme/billing/scripts/x';\n"],
            ['acme/projects/Billing/project.yaml', projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' })],
            ['acme/workspace.yaml', undefined],
            ['acme/projects/Sales/flows/A copy.flow.yaml', undefined],
            [NOTIFY_PATH, repoFlowToYaml(NOTIFY)],
        ];
        const files = validTree();
        const index = treeIndex(tree(files));
        for (const [path, text] of steps) {
            if (text === undefined) {
                delete files[path];
                index.remove(path);
            } else {
                files[path] = text;
                index.change(path, text);
            }
            expect(index.issues()).toEqual(validateWorkspaceTree(tree({ ...files })));
        }
        expect(index.issues().errors.length).toBeGreaterThan(3);
    });

    test('a changed file keeps its place in the tree, an added one comes last: the first file holding an id keeps it', () => {
        const index = treeIndex(tree(validTree()));
        const copy = 'acme/projects/Sales/flows/A copy.flow.yaml';
        index.change(copy, repoFlowToYaml(NOTIFY));
        index.change(NOTIFY_PATH, repoFlowToYaml(NOTIFY));
        expect(index.issues().errors).toEqual([{ path: copy, message: `The id "${NOTIFY_ID}" is also in ${NOTIFY_PATH}.` }]);
        index.remove(NOTIFY_PATH);
        index.change(NOTIFY_PATH, repoFlowToYaml(NOTIFY));
        expect(index.issues().errors).toEqual([{ path: NOTIFY_PATH, message: `The id "${NOTIFY_ID}" is also in ${copy}.` }]);
    });

    test('a bulk change rebuilds it in full from the tree, in one call', () => {
        const index = treeIndex(tree(validTree()));
        index.change('acme/projects/Sales/notes.txt', '');
        const { [TOTALS_PATH]: _, ...files } = validTree();
        index.rebuild({ workspace: W, files });
        expect(index.issues()).toEqual({
            errors: [
                {
                    path: LOAD_ORDERS_PATH,
                    message: 'Node "ts" uses the script "@w/acme/sales/scripts/lib/totals", which is not in the workspace.',
                },
            ],
            warnings: [],
        });
    });
});
