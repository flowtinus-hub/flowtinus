import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { signedIn } from '../helpers/signed-in';
import { ANA, insertWorkspace, workspaceHandleOf, wsPath } from '../helpers/workspaces';
import type { RunRecord } from '@flowtinus/core';
import { followRunEvents } from '#features/runs/run-events';
import { Keyring } from '#shared/crypto/keyring';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { Supervisor } from '../../supervisor/supervisor';
import { silentLogger } from '#shared/logging/logger';
import { inProcessExecutor } from '../../supervisor/workers/executor';

setDefaultTimeout(30_000);

/**
 * A project's scripts over HTTP (paths in folders, revisions as the flow drafts, moves and deletes with who imports
 * them), and a TypeScript component that imports one, run by a supervisor: the run keeps the scripts as they were
 * when it was queued.
 */
describe('scripts api', () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let supervisor: Supervisor;
    let stopFollowing: () => Promise<void>;
    let projectId: string;
    let sharedLib: string;
    const workspaceId = crypto.randomUUID();
    const P = `@w/${workspaceHandleOf(workspaceId)}/scripts/scripts/`;
    let headers: Record<string, string>;
    const call = async (method: string, path: string, body?: unknown) => {
        const response = await app.request(wsPath(workspaceId, path), {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const scripts = async () =>
        (await call('GET', `/projects/${projectId}/scripts`)).body as {
            scripts: { path: string; revision: number; exports: { name: string; typeOnly: boolean; function?: true }[] }[];
            folders: string[];
        };
    const content = async (path: string) =>
        (await call('GET', `/projects/${projectId}/scripts/content?path=${encodeURIComponent(path)}`)).body;

    beforeAll(async () => {
        db = await openDatabase('memory://');
        await insertWorkspace(db, workspaceId, 'acme');
        headers = { ...(await signedIn(db, ANA)), 'content-type': 'application/json' };
        const keyring = new Keyring([{ version: 't', key: new Uint8Array(32).fill(5) }]);
        app = createApp(db, 'DEV', keyring);
        stopFollowing = await followRunEvents(db);
        supervisor = new Supervisor({ db, keyring, executor: inProcessExecutor(), tags: ['default'], logger: silentLogger(), pollMs: 200 });
        await supervisor.start();
        projectId = (await call('POST', '/projects', { name: 'Scripts' })).body.id as string;
    });

    afterAll(async () => {
        await supervisor.stop();
        await stopFollowing();
        await db.close();
    });

    test('scripts and folders by path: listed with what each exports (not their code), the path rules, what is taken, 1 MB at most', async () => {
        expect(
            (
                await call('POST', `/projects/${projectId}/scripts`, {
                    kind: 'script',
                    path: '/upload/types.ts',
                    content: 'export const a = 1;',
                })
            ).status,
        ).toBe(201);
        expect((await call('POST', `/projects/${projectId}/scripts`, { kind: 'folder', path: 'empty/inner' })).status).toBe(201);
        const list = await scripts();
        expect(list.scripts.map(s => [s.path, s.revision, s.exports])).toEqual([['upload/types', 0, [{ name: 'a', typeOnly: false }]]]);
        expect(list.folders).toEqual(['empty', 'empty/inner', 'upload']);
        expect(await content('upload/types')).toEqual({
            path: 'upload/types',
            importPath: `${P}upload/types`,
            content: 'export const a = 1;',
            revision: 0,
        });
        expect((await call('GET', `/projects/${projectId}/scripts/content?path=nope`)).status).toBe(404);
        const huge = await call('POST', `/projects/${projectId}/scripts`, {
            kind: 'script',
            path: 'huge',
            content: 'x'.repeat(1024 * 1024 + 1),
        });
        expect(huge.status).toBe(400);
        expect((huge.body.error as { fields: { content: string } }).fields.content).toContain('at most 1 MB');

        const taken = await call('POST', `/projects/${projectId}/scripts`, { kind: 'script', path: 'upload/types' });
        expect(taken.status).toBe(409);
        const bad = await call('POST', `/projects/${projectId}/scripts`, { kind: 'script', path: 'bad name' });
        expect(bad.status).toBe(400);
        expect((bad.body.error as { fields: { path: string } }).fields.path).toContain('is not a valid name');
    });

    test('a save over the revision it read; one from elsewhere in between is a conflict', async () => {
        const saved = await call('PUT', `/projects/${projectId}/scripts/content`, {
            path: 'upload/types',
            content: 'export const a = 2;',
            revision: 0,
        });
        expect(saved.body).toEqual({ revision: 1 });
        expect(
            (await call('PUT', `/projects/${projectId}/scripts/content`, { path: 'upload/types', content: 'stale', revision: 0 })).status,
        ).toBe(409);
        expect((await call('PUT', `/projects/${projectId}/scripts/content`, { path: 'nope', content: '', revision: 0 })).status).toBe(404);
        expect(
            (
                await call('PUT', `/projects/${projectId}/scripts/content`, {
                    path: 'upload/types',
                    content: 'x'.repeat(1024 * 1024 + 1),
                    revision: 1,
                })
            ).status,
        ).toBe(400);
        expect((await scripts()).scripts[0]!.exports).toEqual([{ name: 'a', typeOnly: false }]);
    });

    test('a TypeScript component imports a script; the run takes only what it imports, by hash, as it was when queued', async () => {
        await call('POST', `/projects/${projectId}/scripts`, { kind: 'script', path: 'unused/big', content: 'export const big = 1;' });
        await call('PUT', `/projects/${projectId}/scripts/content`, {
            path: 'upload/types',
            content: `export interface IItem { n: number }\nexport function double(item: IItem): number { return item.n * 2; }\n`,
            revision: 1,
        });
        const flowId = (await call('POST', `/projects/${projectId}/flows`, { name: 'Uses a script', folderId: null })).body.id as string;
        const draft = (await call('GET', `/flows/${flowId}/draft`)).body as { flow: Record<string, unknown> };
        const code = `import { double, type IItem } from '${P}upload/types';
async function process($input: IItem) {
  log('doubling ' + $input.n);
  return double($input);
}`;
        await call('PUT', `/flows/${flowId}/draft`, {
            revision: 0,
            flow: {
                ...draft.flow,
                nodes: [
                    {
                        id: 'start',
                        type: 'start',
                        position: { x: 0, y: 0 },
                        config: { acceptsInput: true, testInput: '[{"n": 2}, {"n": 5}]' },
                    },
                    { id: 'ts', type: 'typescript', position: { x: 160, y: 0 }, config: { code } },
                    { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
                ],
                edges: [
                    { source: 'start', sourcePort: 'out-0', target: 'ts', targetPort: 'in-0' },
                    { source: 'ts', sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
                ],
            },
        });

        // who imports the script (before a move or a delete)
        expect((await call('GET', `/projects/${projectId}/scripts/usage?path=upload`)).body).toEqual({
            flows: [{ id: flowId, name: 'Uses a script' }],
            scripts: [],
        });

        const id = (await call('POST', `/flows/${flowId}/runs`, { mode: 'validation' })).body.id;
        // only the script it imports went with the run, by the hash of its code
        const [queued] = await db.query<{ scripts: Record<string, string> }>('SELECT scripts FROM test_runs WHERE id = $1', [id]);
        expect(Object.keys(queued!.scripts)).toEqual([`${P}upload/types`]);
        expect(queued!.scripts[`${P}upload/types`]).toMatch(/^[0-9a-f]{64}$/);
        // changed right after: the run keeps what it was queued with
        await call('PUT', `/projects/${projectId}/scripts/content`, {
            path: 'upload/types',
            content: 'export const broken = ;',
            revision: 2,
        });
        let record: RunRecord | null = null;
        for (let i = 0; i < 200 && !record; i++) {
            const run = await call('GET', `/runs/${id}`);
            record = run.body.status === 'queued' || run.body.status === 'running' ? null : (run.body.record as RunRecord);
            await new Promise(resolve => setTimeout(resolve, 20));
        }

        const ts = record!.components.find(c => c.nodeId === 'ts')!;
        expect(record!.status).toBe('completed');
        expect(ts.outputSample['out-0']).toEqual([
            { n: 2, result: 4 },
            { n: 5, result: 10 },
        ]);
        expect(ts.logs.map(l => l.message)).toEqual(['doubling 2', 'doubling 5', expect.any(String)]);
    });

    test('a folder moved takes its scripts (and the empty folders); deleted, everything in it goes', async () => {
        expect((await call('POST', `/projects/${projectId}/scripts/move`, { from: 'upload', to: 'files/upload' })).body).toEqual({
            path: 'files/upload',
        });
        expect((await scripts()).scripts.map(s => s.path)).toEqual(['files/upload/types', 'unused/big']);
        expect((await call('POST', `/projects/${projectId}/scripts/move`, { from: 'empty', to: 'files/upload/types' })).status).toBe(409);
        await call('POST', `/projects/${projectId}/scripts/delete`, { path: 'files' });
        await call('POST', `/projects/${projectId}/scripts/delete`, { path: 'empty' });
        await call('POST', `/projects/${projectId}/scripts/delete`, { path: 'unused' });
        expect(await scripts()).toEqual({ scripts: [], folders: [] });
    });

    test('a flow importing a script that does not exist does not run: it says which component and which import', async () => {
        const flowId = (await call('POST', `/projects/${projectId}/flows`, { name: 'Broken import', folderId: null })).body.id as string;
        const draft = (await call('GET', `/flows/${flowId}/draft`)).body as { flow: Record<string, unknown> };
        await call('PUT', `/flows/${flowId}/draft`, {
            revision: 0,
            flow: {
                ...draft.flow,
                nodes: [
                    { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
                    {
                        id: 'ts',
                        type: 'typescript',
                        label: 'Shape',
                        position: { x: 160, y: 0 },
                        config: {
                            code: `import { x } from '${P}missing/one';\nasync function process($input) { return x; }`,
                        },
                    },
                    { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
                ],
                edges: [
                    { source: 'start', sourcePort: 'out-0', target: 'ts', targetPort: 'in-0' },
                    { source: 'ts', sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
                ],
            },
        });
        const refused = await call('POST', `/flows/${flowId}/runs`, { mode: 'validation' });
        expect(refused.status).toBe(400);
        expect((refused.body.error as { message: string }).message).toBe(
            `The flow cannot run: "Shape" imports ${P}missing/one, which does not exist.`,
        );
    });

    test("a Script Invoker calls a script's function: the run takes that script; its exports say which names are functions", async () => {
        await call('POST', `/projects/${projectId}/scripts`, {
            kind: 'script',
            path: 'pricing/total',
            content: `export const VAT = 0.2;\nexport function withVat(net: number, rate = VAT): number { return net * (1 + rate); }\n`,
        });
        const listed = (await scripts()).scripts.find(s => s.path === 'pricing/total')!;
        expect(listed.exports).toEqual([
            { name: 'VAT', typeOnly: false },
            { name: 'withVat', typeOnly: false, function: true },
        ]);

        const flowId = (await call('POST', `/projects/${projectId}/flows`, { name: 'Calls a function', folderId: null })).body.id as string;
        const draft = (await call('GET', `/flows/${flowId}/draft`)).body as { flow: Record<string, unknown> };
        await call('PUT', `/flows/${flowId}/draft`, {
            revision: 0,
            flow: {
                ...draft.flow,
                nodes: [
                    { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: { acceptsInput: true, testInput: '[{"net": 10}]' } },
                    {
                        id: 'fn',
                        type: 'script',
                        position: { x: 160, y: 0 },
                        config: {
                            function: `${P}pricing/total#withVat`,
                            arguments: [
                                { name: 'net', type: 'number', value: '$net', expression: true },
                                { name: 'rate', type: '', value: '', expression: false },
                            ],
                        },
                    },
                    { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
                ],
                edges: [
                    { source: 'start', sourcePort: 'out-0', target: 'fn', targetPort: 'in-0' },
                    { source: 'fn', sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
                ],
            },
        });
        expect((await call('GET', `/projects/${projectId}/scripts/usage?path=pricing`)).body).toEqual({
            flows: [{ id: flowId, name: 'Calls a function' }],
            scripts: [],
        });

        const id = (await call('POST', `/flows/${flowId}/runs`, { mode: 'validation' })).body.id;
        const [queued] = await db.query<{ scripts: Record<string, string> }>('SELECT scripts FROM test_runs WHERE id = $1', [id]);
        expect(Object.keys(queued!.scripts)).toEqual([`${P}pricing/total`]);
        let record: RunRecord | null = null;
        for (let i = 0; i < 200 && !record; i++) {
            const run = await call('GET', `/runs/${id}`);
            record = run.body.status === 'queued' || run.body.status === 'running' ? null : (run.body.record as RunRecord);
            await new Promise(resolve => setTimeout(resolve, 20));
        }

        expect(record!.status).toBe('completed');
        expect(record!.components.find(c => c.nodeId === 'fn')!.outputSample['out-0']).toEqual([{ net: 10, result: 12 }]);
    });

    test('by path (expression): a Flow Invoker names a flow in a folder, that one a script function; the run takes every flow and script', async () => {
        await call('POST', `/projects/${projectId}/scripts`, {
            kind: 'script',
            path: 'text/case',
            content: `export function shout(s: string) { return s.toUpperCase() + '!'; }\n`,
        });
        const folderId = (await call('POST', `/projects/${projectId}/folders`, { name: 'Helpers', parentId: null })).body.id as string;
        const save = async (name: string, folder: string | null, nodes: unknown[], edges: unknown[]) => {
            const id = (await call('POST', `/projects/${projectId}/flows`, { name, folderId: folder })).body.id as string;
            const draft = (await call('GET', `/flows/${id}/draft`)).body as { flow: Record<string, unknown> };
            await call('PUT', `/flows/${id}/draft`, { revision: 0, flow: { ...draft.flow, nodes, edges } });
            return id;
        };
        const line = (ids: string[]) =>
            ids.slice(1).map((id, i) => ({ source: ids[i], sourcePort: 'out-0', target: id, targetPort: 'in-0' }));
        // Helpers/Shout: a Script Invoker naming its function by expression
        await save(
            'Shout',
            folderId,
            [
                { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: { acceptsInput: true } },
                {
                    id: 'fn',
                    type: 'script',
                    position: { x: 160, y: 0 },
                    config: {
                        function: '$dynamic',
                        functionPath: { value: `'${P}text/' + 'case#shout'`, expression: true },
                        arguments: [{ name: 's', value: '$word', expression: true }],
                    },
                },
                { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
            ],
            line(['start', 'fn', 'end']),
        );
        // the root: a Flow Invoker naming that flow by its path (any case)
        const rootId = await save(
            'Names a flow',
            null,
            [
                { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: { acceptsInput: true, testInput: '[{"word": "hi"}]' } },
                {
                    id: 'call',
                    type: 'flow',
                    position: { x: 160, y: 0 },
                    config: { flowId: '$dynamic', flowPath: { value: "'helpers/' + 'SHOUT'", expression: true }, sendEnvelope: true },
                },
                { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
            ],
            line(['start', 'call', 'end']),
        );

        const id = (await call('POST', `/flows/${rootId}/runs`, { mode: 'validation' })).body.id;
        const [queued] = await db.query<{
            scripts: Record<string, string>;
            called_flows: { id: string; path?: string; unavailable?: string }[];
        }>('SELECT scripts, called_flows FROM test_runs WHERE id = $1', [id]);
        // every flow of the project (with its path), the root as one that cannot be called; every script
        expect(queued!.called_flows.find(c => c.path === 'Helpers/Shout')).toBeDefined();
        expect(queued!.called_flows.find(c => c.id === rootId)).toMatchObject({
            path: 'Names a flow',
            unavailable: expect.stringContaining('circular'),
        });
        // a flow of the project whose script is gone does not stop the run: only a call to it would fail
        expect(queued!.called_flows.find(c => c.path === 'Uses a script')?.unavailable).toContain('which does not exist');
        expect(Object.keys(queued!.scripts).sort()).toEqual((await scripts()).scripts.map(s => `${P}${s.path}`).sort());
        let record: RunRecord | null = null;
        for (let i = 0; i < 200 && !record; i++) {
            const run = await call('GET', `/runs/${id}`);
            record = run.body.status === 'queued' || run.body.status === 'running' ? null : (run.body.record as RunRecord);
            await new Promise(resolve => setTimeout(resolve, 20));
        }

        expect(record!.status).toBe('completed');
        expect(record!.components.find(c => c.nodeId === 'call')!.outputSample['out-0']).toEqual([{ word: 'hi', result: 'HI!' }]);
    });

    test("the editor's Run imports a script of another project by its import path, as it is being edited; an archived project's or another workspace's is not one", async () => {
        const ws = workspaceHandleOf(workspaceId);
        const shared = (sharedLib = (await call('POST', '/projects', { name: 'Shared Lib' })).body.id as string);
        const old = (await call('POST', '/projects', { name: 'Old Lib' })).body.id as string;
        await call('POST', `/projects/${shared}/scripts`, {
            kind: 'script',
            path: 'math/round',
            content: `export const round = (n: number) => Math.round(n);\n`,
        });
        await call('POST', `/projects/${projectId}/scripts`, {
            kind: 'script',
            path: 'prices',
            content: `import { round } from '@w/${ws}/shared-lib/scripts/math/round';\nexport const price = (n: number) => round(n * 1.5);\n`,
        });
        await call('POST', `/projects/${old}/scripts`, { kind: 'script', path: 'gone', content: 'export const x = 1;' });
        await call('POST', `/projects/${old}/archive`);
        const flowOf = async (name: string, code: string) => {
            const id = (await call('POST', `/projects/${projectId}/flows`, { name, folderId: null })).body.id as string;
            const draft = (await call('GET', `/flows/${id}/draft`)).body as { flow: Record<string, unknown> };
            await call('PUT', `/flows/${id}/draft`, {
                revision: 0,
                flow: {
                    ...draft.flow,
                    nodes: [
                        { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: { acceptsInput: true, testInput: '[{"n": 3}]' } },
                        { id: 'ts', type: 'typescript', label: 'Price', position: { x: 160, y: 0 }, config: { code } },
                        { id: 'end', type: 'end', position: { x: 320, y: 0 }, config: {} },
                    ],
                    edges: [
                        { source: 'start', sourcePort: 'out-0', target: 'ts', targetPort: 'in-0' },
                        { source: 'ts', sourcePort: 'out-0', target: 'end', targetPort: 'in-0' },
                    ],
                },
            });
            return call('POST', `/flows/${id}/runs`, { mode: 'validation' });
        };
        const finished = async (id: unknown) => {
            for (let i = 0; i < 200; i++) {
                const run = await call('GET', `/runs/${id}`);
                if (run.body.status !== 'queued' && run.body.status !== 'running') {
                    return run.body.record as RunRecord;
                }
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            throw new Error('the run did not end');
        };

        const ran = await flowOf(
            'Cross project',
            `import { price } from '${P}prices';\nasync function process($input) { return price($input.n); }`,
        );
        const [queued] = await db.query<{ scripts: Record<string, string> }>('SELECT scripts FROM test_runs WHERE id = $1', [ran.body.id]);
        expect(Object.keys(queued!.scripts).sort()).toEqual([`${P}prices`, `@w/${ws}/shared-lib/scripts/math/round`]);
        const record = await finished(ran.body.id);
        expect(record.status).toBe('completed');
        expect(record.components.find(c => c.nodeId === 'ts')!.outputSample['out-0']).toEqual([{ n: 3, result: 5 }]);

        const archived = await flowOf(
            'Archived import',
            `import { x } from '@w/${ws}/old-lib/scripts/gone';\nasync function process() { return x; }`,
        );
        expect((archived.body.error as { message: string }).message).toBe(
            `The flow cannot run: "Price" imports @w/${ws}/old-lib/scripts/gone, which does not exist.`,
        );

        const foreign = await flowOf(
            'Foreign import',
            `import { x } from '@w/elsewhere/shared-lib/scripts/math/round';\nasync function process() { return x; }`,
        );
        expect((foreign.body.error as { message: string }).message).toBe(
            `The flow cannot run: "Price" imports @w/elsewhere/shared-lib/scripts/math/round: only scripts of this workspace (@w/${ws}/<project>/scripts/<path>).`,
        );
    });

    test("moving a script rewrites the imports of it in another project's flows and scripts; its usage names them", async () => {
        const ws = workspaceHandleOf(workspaceId);
        const shared = sharedLib;
        const lib = `@w/${ws}/shared-lib/scripts/`;
        const flowId = (await call('POST', `/projects/${projectId}/flows`, { name: 'Rounds', folderId: null })).body.id as string;
        const draft = (await call('GET', `/flows/${flowId}/draft`)).body as { flow: Record<string, unknown> };
        await call('PUT', `/flows/${flowId}/draft`, {
            revision: 0,
            flow: {
                ...draft.flow,
                nodes: [
                    { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
                    {
                        id: 'ts',
                        type: 'typescript',
                        position: { x: 160, y: 0 },
                        config: { code: `import { round } from '${lib}math/round';` },
                    },
                    { id: 'fn', type: 'script', position: { x: 320, y: 0 }, config: { function: `${lib}math/round#round` } },
                    { id: 'end', type: 'end', position: { x: 480, y: 0 }, config: {} },
                ],
                edges: [],
            },
        });
        // a script of the same path in this project is another script: it does not move
        await call('POST', `/projects/${projectId}/scripts`, {
            kind: 'script',
            path: 'math/round',
            content: `import { round } from '${P}math/round';\n`,
        });

        expect((await call('GET', `/projects/${shared}/scripts/usage?path=math`)).body).toEqual({
            flows: [{ id: flowId, name: 'Rounds', project: 'Scripts' }],
            scripts: [`${P}prices`],
        });

        expect((await call('POST', `/projects/${shared}/scripts/move`, { from: 'math', to: 'numbers' })).status).toBe(200);
        expect((await content('prices')).content).toContain(`from '${lib}numbers/round'`);
        expect((await content('math/round')).content).toBe(`import { round } from '${P}math/round';\n`);
        const moved = (await call('GET', `/flows/${flowId}/draft`)).body as { flow: { nodes: { config: Record<string, unknown> }[] } };
        expect(
            moved.flow.nodes
                .map(n => n.config.code ?? n.config.function)
                .filter(Boolean)
                .sort(),
        ).toEqual([`${lib}numbers/round#round`, `import { round } from '${lib}numbers/round';`]);
    });
});
