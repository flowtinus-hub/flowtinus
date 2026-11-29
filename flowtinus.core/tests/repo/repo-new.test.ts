import { describe, expect, test } from 'bun:test';
import { GITATTRIBUTES, isRepoId, newRepoFiles, newRepoPath, repoFlowFromYaml, validateWorkspaceTree, workspaceToYaml, type RepoPlace } from '../../src/index';

const TREE = { '.gitattributes': GITATTRIBUTES, 'acme/workspace.yaml': workspaceToYaml() };

const withProject = { ...TREE, 'acme/projects/Sales/project.yaml': 'id: 00000000-0000-4000-8000-000000000001\n' };

const made = (result: ReturnType<typeof newRepoFiles>) => {
    if (!result.ok) {
        throw new Error(JSON.stringify(result));
    }
    return result.files;
};

const valid = (files: Record<string, string>) =>
    expect(validateWorkspaceTree({ workspace: 'acme', files })).toEqual({ errors: [], warnings: [] });

const idOf = (text: string) => /^id: (.+)$/m.exec(text)?.[1] ?? '';

describe('newRepoFiles', () => {
    test('a workspace gets its workspace.yaml, and the repository its .gitattributes when it has none', () => {
        const files = made(newRepoFiles({ kind: 'workspace', path: 'acme' }, {}));
        expect(files).toEqual({ 'acme/workspace.yaml': workspaceToYaml(), '.gitattributes': GITATTRIBUTES });
        valid(files);
        expect(made(newRepoFiles({ kind: 'workspace', path: 'beta' }, TREE))).toEqual({ 'beta/workspace.yaml': workspaceToYaml() });
    });

    test('a project, a flow and a connection each get a fresh id', () => {
        const project = made(newRepoFiles({ kind: 'project', path: 'acme/projects/Sales' }, TREE));
        expect(isRepoId(idOf(project['acme/projects/Sales/project.yaml']!))).toBe(true);
        const flow = made(newRepoFiles({ kind: 'flow', path: 'acme/projects/Sales/flows/Load.flow.yaml' }, withProject));
        const read = repoFlowFromYaml(flow['acme/projects/Sales/flows/Load.flow.yaml']!, 'Load');
        expect(read.ok && isRepoId(read.value.flow.id ?? '')).toBe(true);
        const connection = made(newRepoFiles({ kind: 'connection', path: 'acme/connections/DB.yaml', type: 'postgresql' }, TREE));
        expect(connection['acme/connections/DB.yaml']).toContain('type: postgresql\n');
        expect(idOf(connection['acme/connections/DB.yaml']!)).not.toBe(idOf(project['acme/projects/Sales/project.yaml']!));
        valid({ ...withProject, ...flow, ...connection });
    });

    test('a script gets the starting code the app gives one', () => {
        const files = made(newRepoFiles({ kind: 'script', path: 'acme/projects/Sales/scripts/util/dates.ts' }, withProject));
        expect(Object.keys(files)).toEqual(['acme/projects/Sales/scripts/util/dates.ts']);
        expect(files['acme/projects/Sales/scripts/util/dates.ts']).toContain('export function');
        valid({ ...withProject, ...files });
    });

    test('a folder of flows or of scripts is kept by its .gitkeep', () => {
        expect(made(newRepoFiles({ kind: 'folder', path: 'acme/projects/Sales/flows/Daily' }, withProject))).toEqual({
            'acme/projects/Sales/flows/Daily/.gitkeep': '',
        });
        const scripts = made(newRepoFiles({ kind: 'folder', path: 'acme/projects/Sales/scripts/util' }, withProject));
        expect(scripts).toEqual({ 'acme/projects/Sales/scripts/util/.gitkeep': '' });
        valid({ ...withProject, ...scripts });
    });

    test('refuses what is already there', () => {
        expect(newRepoFiles({ kind: 'workspace', path: 'acme' }, TREE)).toEqual({ ok: false, reason: 'there' });
        const flow = { ...withProject, 'acme/projects/Sales/flows/Daily/Load.flow.yaml': '' };
        expect(newRepoFiles({ kind: 'folder', path: 'acme/projects/Sales/flows/Daily' }, flow)).toEqual({ ok: false, reason: 'there' });
    });

    test('refuses a path where that kind does not live, with where it does', () => {
        expect(newRepoFiles({ kind: 'workspace', path: 'repos/acme' }, {})).toEqual({
            ok: false,
            reason: 'misplaced',
            where: '<workspace>/workspace.yaml, at the top of the repository',
        });
        expect(newRepoFiles({ kind: 'script', path: 'acme/projects/Sales/flows/x.ts' }, withProject)).toMatchObject({
            reason: 'misplaced',
            where: '<workspace>/projects/<project>/scripts/[<folder>/…]<name>.ts',
        });
        expect(newRepoFiles({ kind: 'folder', path: 'acme/projects/Sales/flows' }, withProject)).toMatchObject({ reason: 'misplaced' });
    });

    test('refuses a name validate would refuse, or a workspace name that is no handle', () => {
        expect(newRepoFiles({ kind: 'folder', path: 'acme/projects/Sales/flows/Daily.' }, withProject)).toEqual({
            ok: false,
            reason: 'invalid',
            issues: [{ path: 'acme/projects/Sales/flows/Daily.', message: 'The folder name "Daily." is not valid: Not ending in a dot.' }],
        });
        expect(newRepoFiles({ kind: 'workspace', path: 'Acme Co' }, {})).toEqual({
            ok: false,
            reason: 'invalid',
            issues: [
                {
                    path: 'Acme Co/workspace.yaml',
                    message: 'The workspace name "Acme Co" is not a handle: lowercase letters (a-z), digits and hyphens, at most 40.',
                },
            ],
        });
    });
});

describe('newRepoPath', () => {
    const flows = { kind: 'folder', workspace: 'acme', project: 'Sales', folders: ['Daily'] } satisfies RepoPlace;
    const scripts = { kind: 'scriptFolder', workspace: 'acme', project: 'Sales', path: 'lib' } satisfies RepoPlace;

    test('the path a request takes for a name, at the place it is made', () => {
        expect(newRepoPath('workspace', { kind: 'repository' }, 'beta')).toBe('beta');
        expect(newRepoPath('project', { kind: 'workspace', workspace: 'acme' }, 'Billing')).toBe('acme/projects/Billing');
        expect(newRepoPath('connection', { kind: 'project', workspace: 'acme', project: 'Sales' }, 'DB')).toBe('acme/connections/DB.yaml');
        expect(newRepoPath('flow', flows, 'Load')).toBe('acme/projects/Sales/flows/Daily/Load.flow.yaml');
        expect(newRepoPath('folder', flows, 'ERP')).toBe('acme/projects/Sales/flows/Daily/ERP');
        expect(newRepoPath('script', scripts, 'dates')).toBe('acme/projects/Sales/scripts/lib/dates.ts');
        expect(newRepoPath('folder', scripts, 'util')).toBe('acme/projects/Sales/scripts/lib/util');
        expect(newRepoPath('script', { ...scripts, path: '' }, 'a/b')).toBe('acme/projects/Sales/scripts/a/b.ts');
    });

    test('newRepoFiles makes what it names', () => {
        expect(Object.keys(made(newRepoFiles({ kind: 'flow', path: newRepoPath('flow', flows, 'Load') }, withProject)))).toEqual([
            'acme/projects/Sales/flows/Daily/Load.flow.yaml',
        ]);
        expect(Object.keys(made(newRepoFiles({ kind: 'folder', path: newRepoPath('folder', scripts, 'util') }, withProject)))).toEqual([
            'acme/projects/Sales/scripts/lib/util/.gitkeep',
        ]);
    });
});
