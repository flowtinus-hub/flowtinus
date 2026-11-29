import { describe, expect, test } from 'bun:test';
import { connectionToYaml, projectToYaml, repoFlowToYaml, validateRepoFile, validateTreeFacts, validateWorkspaceTree, type FlowFile } from '../../src/index';

const at = (x: number) => ({ x, y: 0 });

const LOAD: FlowFile = {
    version: 1,
    id: '00000000-0000-4000-8000-00000000f001',
    name: '',
    nodes: [
        { id: 'start', type: 'start', position: at(0), config: {} },
        {
            id: 'read',
            type: 'sqlserver',
            position: at(100),
            config: { connection: '00000000-0000-4000-8000-00000000c001', query: 'SELECT 1' },
        },
        {
            id: 'ts',
            type: 'typescript',
            position: at(200),
            config: {
                code: "import { total } from '@w/acme/sales/scripts/lib/totals';\nasync function process($input: Data) {\n  return $input;\n}\n",
            },
        },
        { id: 'call', type: 'flow', position: at(300), config: { flowId: '00000000-0000-4000-8000-00000000f002' } },
        { id: 'end', type: 'end', position: at(900), config: {} },
    ],
    edges: [
        { source: 'start', sourcePort: 'out-0', target: 'read', targetPort: 'in-0' },
        { source: 'read', sourcePort: 'out-0', target: 'ts', targetPort: 'in-0' },
        { source: 'ts', sourcePort: 'out-0', target: 'call', targetPort: 'in-0' },
        { source: 'call', sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
    ],
};

const LOAD_PATH = 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml';
const SCHEDULE = {
    id: '00000000-0000-4000-8000-0000000000a1',
    cron: '0 * * * *',
    timezone: 'UTC',
    misfire: 'relaxed' as const,
    parameters: {},
};
const HOOK = { id: '00000000-0000-4000-8000-0000000000b1', name: 'Shop', response: 'async' as const };

describe('the validation of one file of the repository format', () => {
    test('a flow gives its id, its name, its trigger ids and the connections, flows and scripts it refers to, whatever the other files', () => {
        const { errors, warnings, facts } = validateRepoFile(LOAD_PATH, repoFlowToYaml(LOAD, { schedules: [SCHEDULE], webhooks: [HOOK] }));
        expect({ errors, warnings }).toEqual({ errors: [], warnings: [] });
        expect(facts).toMatchObject({
            path: LOAD_PATH,
            id: LOAD.id,
            name: 'Load orders',
            triggers: [
                { kind: 'schedule', id: SCHEDULE.id },
                { kind: 'webhook', id: HOOK.id },
            ],
            references: {
                connections: [{ nodeId: 'read', id: '00000000-0000-4000-8000-00000000c001' }],
                flows: [{ nodeId: 'call', id: '00000000-0000-4000-8000-00000000f002' }],
                scripts: [{ nodeId: 'ts', path: '@w/acme/sales/scripts/lib/totals' }],
                imports: [],
            },
        });
    });

    test('a file its reader refuses keeps its id, and gives its own issues: an id not a UUID, a trigger id twice in it', () => {
        const refused = validateRepoFile('acme/connections/Warehouse.yaml', 'id: WAREHOUSE\ntype: oracle\n');
        expect(refused.errors).toEqual([
            { path: 'acme/connections/Warehouse.yaml', message: 'Unknown connection type "oracle".' },
            { path: 'acme/connections/Warehouse.yaml', message: 'The id "WAREHOUSE" is not a UUID in lower case.' },
        ]);
        expect(refused.facts).toMatchObject({ id: 'WAREHOUSE', name: 'Warehouse' });
        const twice = validateRepoFile(
            LOAD_PATH,
            repoFlowToYaml(LOAD, { schedules: [SCHEDULE], webhooks: [{ ...HOOK, id: SCHEDULE.id }] }),
        );
        expect(twice.errors).toEqual([
            { path: LOAD_PATH, message: `The webhook id "${SCHEDULE.id}" is used more than once in this file.` },
        ]);
    });

    test("a project's file gives the project's name issue on its folder; a script gives the path it is found by and its imports", () => {
        const project = validateRepoFile(
            'acme/projects/Sales./project.yaml',
            projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
        );
        expect(project.errors).toEqual([
            { path: 'acme/projects/Sales.', message: 'The project name "Sales." is not valid: Not ending in a dot.' },
        ]);
        expect(project.facts).toMatchObject({ id: '00000000-0000-4000-8000-00000000b001', name: 'Sales.' });
        const script = validateRepoFile(
            'acme/projects/Billing Ops/scripts/tax.ts',
            "import { total } from '@w/acme/sales/scripts/lib/totals';\nimport { rate } from '@w/acme/billing-ops/scripts/tax';\n",
        );
        expect(script.errors).toEqual([]);
        expect(script.facts).toMatchObject({
            script: '@w/acme/billing-ops/scripts/tax',
            references: { imports: ['@w/acme/sales/scripts/lib/totals'] },
        });
    });

    test('the warnings only a server gives come with its environment', () => {
        const here = { connections: [], secrets: [], variables: [] };
        expect(
            validateRepoFile(
                'acme/connections/Warehouse.yaml',
                connectionToYaml({ id: '00000000-0000-4000-8000-00000000c001', type: 'sqlserver' }),
                here,
            ).warnings,
        ).toEqual([{ path: 'acme/connections/Warehouse.yaml', message: 'The connection "Warehouse" is not configured on this server.' }]);
        expect(
            validateRepoFile(
                'acme/connections/Warehouse.yaml',
                connectionToYaml({ id: '00000000-0000-4000-8000-00000000c001', type: 'sqlserver' }),
            ).warnings,
        ).toEqual([]);
    });
});

describe('the cross-file checks run over the facts of every file', () => {
    test("a project's name issue is given once, however many files it has", () => {
        const files = {
            '.gitattributes': '',
            'acme/workspace.yaml': 'format: 1\n',
            'acme/projects/Sales./project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
            'acme/projects/Sales./scripts/a.ts': '',
            'acme/projects/Sales./scripts/b.ts': '',
        };
        expect(validateWorkspaceTree({ workspace: 'acme', files }).errors).toEqual([
            { path: 'acme/projects/Sales.', message: 'The project name "Sales." is not valid: Not ending in a dot.' },
        ]);
    });

    test('validateTreeFacts finds what refers to a file that is not in the tree', () => {
        const { facts } = validateRepoFile(LOAD_PATH, repoFlowToYaml(LOAD));
        expect(validateTreeFacts({ workspace: 'acme', facts: [facts] }).errors).toEqual([
            { path: 'acme/workspace.yaml', message: 'The workspace has no workspace.yaml.' },
            { path: 'acme/projects/Sales/project.yaml', message: 'The project has no project.yaml (it holds its id).' },
            {
                path: LOAD_PATH,
                message: 'Node "call" calls the flow "00000000-0000-4000-8000-00000000f002", which is not in the workspace.',
            },
            { path: LOAD_PATH, message: 'Node "ts" uses the script "@w/acme/sales/scripts/lib/totals", which is not in the workspace.' },
            {
                path: LOAD_PATH,
                message:
                    'Node "read" uses the connection "00000000-0000-4000-8000-00000000c001", which is not declared in acme/connections.',
            },
        ]);
    });
});
