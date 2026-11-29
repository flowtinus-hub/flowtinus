import { describe, expect, test } from 'bun:test';
import { GITATTRIBUTES, connectionToYaml, isRepoId, projectToYaml, relativeScriptImports, repoFlowToYaml, validateWorkspaceTree, workspaceToYaml, type FlowFile, type FlowFileNode } from '../../src/index';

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

const LOAD_ORDERS = flow('00000000-0000-4000-8000-00000000f001', [
    { id: 'read', type: 'sqlserver', position: at(100), config: { connection: '00000000-0000-4000-8000-00000000c001', query: 'SELECT 1' } },
    {
        id: 'ts',
        type: 'typescript',
        position: at(200),
        config: {
            code: "import { total } from '@w/acme/sales/scripts/lib/totals';\nasync function process($input: Data) {\n  return $SECRETS.token + VARIABLES.region;\n}\n",
        },
    },
    { id: 'call', type: 'flow', position: at(300), config: { flowId: '00000000-0000-4000-8000-00000000f002' } },
]);

const NOTIFY = flow('00000000-0000-4000-8000-00000000f002', [{ id: 'log', type: 'log', position: at(100), config: { message: 'done' } }]);

const W = 'acme';

const validTree = (): Record<string, string> => ({
    '.gitattributes': GITATTRIBUTES,
    'acme/workspace.yaml': workspaceToYaml(),
    'acme/connections/Warehouse.yaml': connectionToYaml({ id: '00000000-0000-4000-8000-00000000c001', type: 'sqlserver' }),
    'acme/projects/Sales/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
    'acme/projects/Sales/flows/Daily/Load orders.flow.yaml': repoFlowToYaml(LOAD_ORDERS),
    'acme/projects/Sales/flows/Notify.flow.yaml': repoFlowToYaml(NOTIFY),
    'acme/projects/Sales/flows/Empty/.gitkeep': '',
    'acme/projects/Sales/scripts/lib/totals.ts': 'export const total = 1;\n',
    'other/workspace.yaml': 'format: 9\n',
});

const HERE = { connections: ['00000000-0000-4000-8000-00000000c001'], secrets: ['token'], variables: ['region'] };

const validate = (files: Record<string, string>, here = HERE) => validateWorkspaceTree({ workspace: W, files, environment: here });

describe('the validation of a whole workspace tree', () => {
    test('a consistent tree, with everything configured here, has no errors and no warnings; other workspaces are not read', () => {
        expect(validate(validTree())).toEqual({ errors: [], warnings: [] });
    });
});

const NOTIFY_PATH = 'acme/projects/Sales/flows/Notify.flow.yaml';

const EVERY_HOUR = {
    id: '00000000-0000-4000-8000-0000000000a1',
    cron: '0 * * * *',
    timezone: 'UTC',
    misfire: 'relaxed' as const,
    parameters: {},
};

const HOOK = { id: '00000000-0000-4000-8000-0000000000b1', name: 'Shop', response: 'async' as const };

const errorsOf = (changes: Record<string, string | undefined>, here = HERE) => {
    const files = { ...validTree(), ...changes };
    for (const [path, text] of Object.entries(changes)) {
        if (text === undefined) {
            delete files[path];
        }
    }
    return validate(files as Record<string, string>, here).errors;
};

describe('errors, which refuse the tree', () => {
    test('a file that is not valid YAML, or that its reader refuses', () => {
        expect(errorsOf({ [NOTIFY_PATH]: 'nodes: [' })).toContainEqual({
            path: NOTIFY_PATH,
            message: expect.stringContaining('Not valid YAML'),
        });
        expect(errorsOf({ 'acme/connections/Warehouse.yaml': 'id: 00000000-0000-4000-8000-00000000c001\ntype: oracle\n' })).toEqual([
            { path: 'acme/connections/Warehouse.yaml', message: 'Unknown connection type "oracle".' },
        ]);
        expect(errorsOf({ 'acme/workspace.yaml': 'format: 2\n' })).toEqual([
            { path: 'acme/workspace.yaml', message: 'Unknown format 2 (this app reads 1).' },
        ]);
        expect(errorsOf({ 'acme/projects/Sales/project.yaml': 'icon: cart\n' })).toEqual([
            { path: 'acme/projects/Sales/project.yaml', message: expect.stringMatching(/^The project has no id/) },
        ]);
    });

    test('a key its schema does not have, at any depth', () => {
        expect(
            errorsOf({ 'acme/connections/Warehouse.yaml': 'id: 00000000-0000-4000-8000-00000000c001\ntype: sqlserver\nhost: db1\n' }),
        ).toEqual([{ path: 'acme/connections/Warehouse.yaml', message: 'Unknown key "host".' }]);
        const notify = repoFlowToYaml(NOTIFY)
            .replace('version: 1', 'version: 1\nname: Notify')
            .replace('  - id: log\n', '  - id: log\n    colour: red\n');
        expect(errorsOf({ [NOTIFY_PATH]: notify })).toEqual([
            { path: NOTIFY_PATH, message: 'Unknown key "name".' },
            { path: NOTIFY_PATH, message: 'Unknown key "nodes[1].colour".' },
        ]);
    });

    test('an id missing, or the same id in two files of a kind', () => {
        expect(
            errorsOf({ [NOTIFY_PATH]: repoFlowToYaml(NOTIFY).replace('id: 00000000-0000-4000-8000-00000000f002\n', '') }),
        ).toContainEqual({
            path: NOTIFY_PATH,
            message: expect.stringMatching(/^The flow has no id/),
        });
        expect(
            errorsOf({
                'acme/projects/Sales/flows/Copy.flow.yaml': repoFlowToYaml(NOTIFY),
                'acme/projects/Billing/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b001', description: '' }),
                'acme/connections/Backup.yaml': connectionToYaml({ id: '00000000-0000-4000-8000-00000000c001', type: 'sqlserver' }),
            }),
        ).toEqual([
            {
                path: 'acme/projects/Sales/flows/Copy.flow.yaml',
                message: `The id "00000000-0000-4000-8000-00000000f002" is also in ${NOTIFY_PATH}.`,
            },
            {
                path: 'acme/projects/Billing/project.yaml',
                message: 'The id "00000000-0000-4000-8000-00000000b001" is also in acme/projects/Sales/project.yaml.',
            },
            {
                path: 'acme/connections/Backup.yaml',
                message: 'The id "00000000-0000-4000-8000-00000000c001" is also in acme/connections/Warehouse.yaml.',
            },
        ]);
    });

    test('a flow, a project or a connection without an id gives a fresh one to paste, another on each validation', () => {
        const pasted = () =>
            errorsOf({
                [NOTIFY_PATH]: repoFlowToYaml(NOTIFY).replace('id: 00000000-0000-4000-8000-00000000f002\n', ''),
                'acme/projects/Sales/project.yaml': 'description: Sales\n',
                'acme/connections/Warehouse.yaml': 'type: sqlserver\n',
            })
                .map(e => /^The (flow|project|connection) has no id: add one, such as "id: (.+)"\.$/.exec(e.message))
                .filter(match => match !== null)
                .map(([, kind, id]) => ({ kind, id: id! }));
        const first = pasted();
        expect(first.map(p => p.kind).sort()).toEqual(['connection', 'flow', 'project']);
        expect(first.every(p => isRepoId(p.id))).toBe(true);
        expect(new Set([...first, ...pasted()].map(p => p.id)).size).toBe(6);
    });

    test('an id that is not a UUID in lower case', () => {
        const upper = '00000000-0000-4000-8000-00000000F002';
        expect(
            errorsOf({
                [NOTIFY_PATH]: repoFlowToYaml(flow(upper, NOTIFY.nodes.slice(1, 2))),
                'acme/projects/Sales/project.yaml': projectToYaml({ id: 'sales', description: '' }),
            }),
        ).toEqual([
            { path: 'acme/projects/Sales/project.yaml', message: 'The id "sales" is not a UUID in lower case.' },
            { path: NOTIFY_PATH, message: `The id "${upper}" is not a UUID in lower case.` },
            {
                path: 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml',
                message: 'Node "call" calls the flow "00000000-0000-4000-8000-00000000f002", which is not in the workspace.',
            },
        ]);
    });

    test('an edge to a node that does not exist (the flow keeps its id: the flows that call it are not in error too)', () => {
        const notify = repoFlowToYaml(NOTIFY).replace('target: end', 'target: gone');
        expect(errorsOf({ [NOTIFY_PATH]: notify })).toEqual([
            { path: NOTIFY_PATH, message: 'Edge 1 connects a node that is not in the flow.' },
        ]);
    });

    test('a call to a flow that is not in the workspace, or to a script that is not in the workspace', () => {
        const LOAD_ORDERS_PATH = 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml';
        expect(errorsOf({ [NOTIFY_PATH]: undefined })).toEqual([
            {
                path: LOAD_ORDERS_PATH,
                message: 'Node "call" calls the flow "00000000-0000-4000-8000-00000000f002", which is not in the workspace.',
            },
        ]);
        expect(
            errorsOf({
                'acme/projects/Sales/scripts/lib/totals.ts': undefined,
                'acme/projects/Billing/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' }),
                'acme/projects/Billing/scripts/lib/totals.ts': 'export const total = 1;\n',
                'acme/projects/Billing/scripts/lib/tax.ts':
                    "import { rate } from '@w/acme/billing/scripts/lib/rates';\nimport { total } from '@w/acme/billing/scripts/lib/totals';\n",
            }),
        ).toEqual([
            {
                path: LOAD_ORDERS_PATH,
                message: 'Node "ts" uses the script "@w/acme/sales/scripts/lib/totals", which is not in the workspace.',
            },
            {
                path: 'acme/projects/Billing/scripts/lib/tax.ts',
                message: 'It imports the script "@w/acme/billing/scripts/lib/rates", which is not in the workspace.',
            },
        ]);
    });

    test("a script of another project is found by the project's handle; one of an archived project or another workspace is not", () => {
        const billing = {
            'acme/projects/Billing Ops/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' }),
            'acme/projects/Billing Ops/scripts/tax.ts': "import { total } from '@w/acme/sales/scripts/lib/totals';\n",
        };
        expect(errorsOf(billing)).toEqual([]);
        const files = {
            ...validTree(),
            ...billing,
            'acme/projects/Billing Ops/scripts/tax.ts':
                "import '@w/acme/old-reports/scripts/x';\nimport '@w/other/sales/scripts/lib/totals';\n",
        };
        expect(validateWorkspaceTree({ workspace: W, files, environment: HERE, archivedProjects: ['Old Reports'] }).errors).toEqual([
            {
                path: 'acme/projects/Billing Ops/scripts/tax.ts',
                message: 'It imports the script "@w/acme/old-reports/scripts/x", which is not in the workspace.',
            },
            {
                path: 'acme/projects/Billing Ops/scripts/tax.ts',
                message: 'It imports the script "@w/other/sales/scripts/lib/totals", which is not in the workspace.',
            },
        ]);
    });

    test('a relative import in a script is an error on its line, naming the @w/... path it points at', () => {
        const TAX = 'acme/projects/Sales/scripts/lib/tax.ts';
        const relative = (specifier: string) => `It imports "${specifier}" by a relative path, which fails when the script runs: import`;
        expect(
            errorsOf({
                'acme/projects/Billing Ops/project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' }),
                [TAX]: [
                    "import { total } from '@w/acme/sales/scripts/lib/totals';",
                    "import { round } from './round';",
                    'export * from "../util/money.ts";',
                    "const rates = await import('../../../Billing Ops/scripts/rates');",
                    "import { x } from '../../../../../other/projects/Sales/scripts/x';",
                    "import { y } from '../../flows/y';",
                ].join('\n'),
            }),
        ).toEqual([
            { path: TAX, line: 2, message: `${relative('./round')} "@w/acme/sales/scripts/lib/round" instead.` },
            { path: TAX, line: 3, message: `${relative('../util/money.ts')} "@w/acme/sales/scripts/util/money" instead.` },
            {
                path: TAX,
                line: 4,
                message: `${relative('../../../Billing Ops/scripts/rates')} "@w/acme/billing-ops/scripts/rates" instead.`,
            },
            {
                path: TAX,
                line: 5,
                message: `${relative('../../../../../other/projects/Sales/scripts/x')} a script of this workspace by its @w/acme/<project>/scripts/<path> path instead.`,
            },
            {
                path: TAX,
                line: 6,
                message: `${relative('../../flows/y')} a script of this workspace by its @w/acme/<project>/scripts/<path> path instead.`,
            },
        ]);
    });

    test("a script's relative imports, each with the @w/... path it points at (none outside the workspace's scripts)", () => {
        const code = [
            "import { total } from '@w/acme/sales/scripts/lib/totals';",
            "import { round } from './round';",
            "const rates = await import('../../../Billing Ops/scripts/rates');",
            "import { y } from '../../flows/y';",
        ].join('\n');
        expect(relativeScriptImports('acme/projects/Sales/scripts/lib/tax.ts', code)).toEqual([
            { specifier: './round', line: 2, target: '@w/acme/sales/scripts/lib/round' },
            { specifier: '../../../Billing Ops/scripts/rates', line: 3, target: '@w/acme/billing-ops/scripts/rates' },
            { specifier: '../../flows/y', line: 4, target: null },
        ]);
    });

    test('a connection a flow uses and the workspace does not declare', () => {
        expect(errorsOf({ 'acme/connections/Warehouse.yaml': undefined }, { ...HERE, connections: [] })).toEqual([
            {
                path: 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml',
                message:
                    'Node "read" uses the connection "00000000-0000-4000-8000-00000000c001", which is not declared in acme/connections.',
            },
        ]);
    });

    test('a project whose handle another project has, archived ones included, or whose name makes no handle', () => {
        const project = (id: string) => projectToYaml({ id: `00000000-0000-4000-8000-00000000b00${id}`, description: '' });
        const files = {
            ...validTree(),
            'acme/projects/sales!/project.yaml': project('2'),
            'acme/projects/Old Reports/project.yaml': project('3'),
            'acme/projects/!!!/project.yaml': project('4'),
        };
        expect(validateWorkspaceTree({ workspace: W, files, environment: HERE, archivedProjects: ['old-reports'] }).errors).toEqual([
            {
                path: 'acme/projects/!!!',
                message: 'The project name "!!!" is not valid: No letter or digit (a-z, 0-9) to make its handle from.',
            },
            { path: 'acme/projects/sales!', message: 'The handle "sales" is taken by the project "Sales".' },
            { path: 'acme/projects/Old Reports', message: 'The handle "old-reports" is taken by the archived project "old-reports".' },
        ]);
    });

    test('names that collide whatever the case or after NFC normalization, once per name', () => {
        const nfc = 'Café';
        const nfd = nfc.normalize('NFD');
        expect(
            errorsOf({
                'acme/projects/Sales/flows/daily/A.flow.yaml': repoFlowToYaml(
                    flow('00000000-0000-4000-8000-00000000f003', NOTIFY.nodes.slice(1, 2)),
                ),
                'acme/projects/Sales/flows/daily/B.flow.yaml': repoFlowToYaml(
                    flow('00000000-0000-4000-8000-00000000f004', NOTIFY.nodes.slice(1, 2)),
                ),
                'acme/connections/WAREHOUSE.yaml': connectionToYaml({ id: '00000000-0000-4000-8000-00000000c002', type: 'sqlserver' }),
                [`acme/projects/Sales/scripts/${nfc}.ts`]: '',
                [`acme/projects/Sales/scripts/${nfd}.ts`]: '',
            }).filter(e => !e.message.startsWith('The script path')),
        ).toEqual([
            { path: 'acme/projects/Sales/flows/daily', message: 'It differs only in case from "acme/projects/Sales/flows/Daily".' },
            { path: 'acme/connections/WAREHOUSE.yaml', message: 'It differs only in case from "acme/connections/Warehouse.yaml".' },
            {
                path: `acme/projects/Sales/scripts/${nfd}.ts`,
                message: `It differs only in Unicode normalization from "acme/projects/Sales/scripts/${nfc}.ts".`,
            },
        ]);
    });

    test('a name breaking the name rule, and a path too long for a clone on Windows', () => {
        const long = 'L'.repeat(60);
        expect(
            errorsOf({
                [NOTIFY_PATH]: undefined,
                'acme/projects/Sales/flows/nul.flow.yaml': repoFlowToYaml(NOTIFY),
                'acme/projects/Sales/flows/x.flow.yaml/.gitkeep': '',
                'acme/connections/con.yaml': connectionToYaml({ id: '00000000-0000-4000-8000-00000000c002', type: 'sqlserver' }),
                'acme/projects/Sales./project.yaml': projectToYaml({ id: '00000000-0000-4000-8000-00000000b002', description: '' }),
                'acme/projects/Sales/scripts/lib/bad name.ts': '',
                [`acme/projects/Sales/flows/${long}/${long}.flow.yaml`]: repoFlowToYaml(
                    flow('00000000-0000-4000-8000-00000000f003', NOTIFY.nodes.slice(1, 2)),
                ),
            }),
        ).toEqual([
            {
                path: 'acme/projects/Sales/flows/nul.flow.yaml',
                message: 'The flow name "nul" is not valid: "nul" is a name Windows reserves.',
            },
            {
                path: 'acme/projects/Sales/flows/x.flow.yaml',
                message: 'The folder name "x.flow.yaml" is not valid: A folder name cannot end in .flow.yaml.',
            },
            { path: 'acme/connections/con.yaml', message: 'The connection name "con" is not valid: "con" is a name Windows reserves.' },
            { path: 'acme/projects/Sales.', message: 'The project name "Sales." is not valid: Not ending in a dot.' },
            {
                path: 'acme/projects/Sales/scripts/lib/bad name.ts',
                message:
                    'The script path "lib/bad name" is not valid: "bad name" is not a valid name: use letters, numbers, - and _ (starting with a letter or a number).',
            },
            {
                path: `acme/projects/Sales/flows/${long}/${long}.flow.yaml`,
                message: 'The path has 157 characters (at most 150), too long for a clone on Windows.',
            },
        ]);
    });

    test("a schedule's cron or time zone that is not valid", () => {
        expect(
            errorsOf({
                [NOTIFY_PATH]: repoFlowToYaml(NOTIFY, {
                    schedules: [
                        { ...EVERY_HOUR, cron: '0 * * *' },
                        { ...EVERY_HOUR, id: '00000000-0000-4000-8000-0000000000a2', timezone: 'Mars/Olympus' },
                    ],
                }),
            }),
        ).toEqual([
            { path: NOTIFY_PATH, message: `Schedule ${EVERY_HOUR.id}: Use 5 fields (minute hour day month weekday) or 6 (second first).` },
            { path: NOTIFY_PATH, message: 'Schedule 00000000-0000-4000-8000-0000000000a2: Unknown time zone: Mars/Olympus.' },
        ]);
    });

    test('a trigger without an id, without a name, or with an unknown misfire or response, as its reader refuses it', () => {
        const text = repoFlowToYaml(NOTIFY, { webhooks: [HOOK] });
        expect(errorsOf({ [NOTIFY_PATH]: text.replace('    name: Shop\n', '') })).toEqual([
            { path: NOTIFY_PATH, message: 'Webhook 1 has no name.' },
        ]);
        expect(errorsOf({ [NOTIFY_PATH]: `${text}    response: later\n` })).toEqual([
            { path: NOTIFY_PATH, message: 'Webhook 1: "response" is one of async, wait.' },
        ]);
        expect(errorsOf({ [NOTIFY_PATH]: text.replace(`  - id: ${HOOK.id}\n    name`, '  - name') })).toEqual([
            { path: NOTIFY_PATH, message: expect.stringMatching(/^Webhook 1 has no id/) },
        ]);
    });

    test('a trigger id not a UUID in lower case, or in two places in the workspace, schedules and webhooks alike', () => {
        const load = 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml';
        expect(
            errorsOf({
                [NOTIFY_PATH]: repoFlowToYaml(NOTIFY, { schedules: [EVERY_HOUR, { ...EVERY_HOUR, id: 'daily' }], webhooks: [HOOK] }),
                [load]: repoFlowToYaml(LOAD_ORDERS, { webhooks: [{ ...HOOK, id: EVERY_HOUR.id }] }),
            }),
        ).toEqual([
            { path: NOTIFY_PATH, message: 'The schedule id "daily" is not a UUID in lower case.' },
            { path: NOTIFY_PATH, message: `The schedule id "${EVERY_HOUR.id}" is also in ${load}.` },
        ]);
        expect(
            errorsOf({ [NOTIFY_PATH]: repoFlowToYaml(NOTIFY, { schedules: [EVERY_HOUR], webhooks: [{ ...HOOK, id: EVERY_HOUR.id }] }) }),
        ).toEqual([{ path: NOTIFY_PATH, message: `The webhook id "${EVERY_HOUR.id}" is used more than once in this file.` }]);
    });

    test('a workspace without its workspace.yaml, a project without its project.yaml', () => {
        expect(errorsOf({ 'acme/workspace.yaml': undefined, 'acme/projects/Sales/project.yaml': undefined })).toEqual([
            { path: 'acme/workspace.yaml', message: 'The workspace has no workspace.yaml.' },
            { path: 'acme/projects/Sales/project.yaml', message: 'The project has no project.yaml (it holds its id).' },
        ]);
    });
});

const warningsOf = (changes: Record<string, string | undefined>, here = HERE) => {
    const files = { ...validTree(), ...changes };
    for (const [path, text] of Object.entries(changes)) {
        if (text === undefined) {
            delete files[path];
        }
    }
    const result = validate(files as Record<string, string>, here);
    expect(result.errors).toEqual([]);
    return result.warnings;
};

describe('warnings, which do not refuse the tree', () => {
    test('a declared connection not configured on this server', () => {
        expect(warningsOf({}, { ...HERE, connections: [] })).toEqual([
            { path: 'acme/connections/Warehouse.yaml', message: 'The connection "Warehouse" is not configured on this server.' },
        ]);
    });

    test('a secret or a variable a flow reads with no value on this server', () => {
        expect(warningsOf({}, { ...HERE, secrets: [], variables: [] })).toEqual([
            { path: 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml', message: 'The secret "token" has no value on this server.' },
            {
                path: 'acme/projects/Sales/flows/Daily/Load orders.flow.yaml',
                message: 'The variable "region" has no value on this server.',
            },
        ]);
    });

    test('a comment in a flow file, which the next save drops', () => {
        expect(warningsOf({ [NOTIFY_PATH]: `# sends the mail\n${repoFlowToYaml(NOTIFY)}` })).toEqual([
            { path: NOTIFY_PATH, message: "It has a comment, which the app's next save drops: a node's notes keep what a comment would." },
        ]);
    });

    test('a repository without .gitattributes', () => {
        expect(warningsOf({ '.gitattributes': undefined })).toEqual([
            { path: '.gitattributes', message: 'The repository has no .gitattributes: a clone on Windows may get CRLF line endings.' },
        ]);
    });

    test("a schedule's parameter the Start does not declare, or an input on a Start that takes none", () => {
        const withSince: FlowFile = {
            ...NOTIFY,
            nodes: NOTIFY.nodes.map(n => (n.type === 'start' ? { ...n, config: { parameters: [{ name: 'since', type: 'text' }] } } : n)),
        };
        const schedule = { ...EVERY_HOUR, parameters: { since: '7', until: '9' }, input: { a: 1 } };
        expect(warningsOf({ [NOTIFY_PATH]: repoFlowToYaml(withSince, { schedules: [schedule] }) })).toEqual([
            { path: NOTIFY_PATH, message: `Schedule ${schedule.id} gives the parameter "until", which the Start does not declare.` },
            { path: NOTIFY_PATH, message: `Schedule ${schedule.id} gives an input, which the Start does not take.` },
        ]);
        const takesInput = {
            ...withSince,
            nodes: withSince.nodes.map(n => (n.type === 'start' ? { ...n, config: { acceptsInput: true } } : n)),
        };
        expect(warningsOf({ [NOTIFY_PATH]: repoFlowToYaml(takesInput, { schedules: [{ ...EVERY_HOUR, input: { a: 1 } }] }) })).toEqual([]);
    });

    test('without a server (no environment), none of the warnings only a server can give', () => {
        expect(validateWorkspaceTree({ workspace: W, files: validTree() })).toEqual({ errors: [], warnings: [] });
    });

    test('a file of the workspace that is not part of the format', () => {
        expect(warningsOf({ 'acme/projects/Sales/flows/README.md': '# Sales\n' })).toEqual([
            { path: 'acme/projects/Sales/flows/README.md', message: 'It is not part of the repository format: it is left out.' },
        ]);
    });
});
