import type { ConnectionTypeName } from '../connections/types/connection-types';
import { newFlowFile } from '../flows/flow-file';
import { repoPath } from '../names/file-name';
import { HANDLE } from '../names/handle';
import { connectionToYaml, GITATTRIBUTES, projectToYaml, repoFlowToYaml, workspaceToYaml } from './repo-files';
import { repoEntry, type RepoEntry, type RepoPlace } from './repo-layout';
import { validateWorkspaceTree, type TreeIssue } from './repo-tree';

export const NEW_SCRIPT = `export function example(): string {\n  return 'hello';\n}\n`;

export type NewRequest =
    | { kind: 'workspace' | 'project' | 'flow' | 'folder' | 'script'; path: string }
    | { kind: 'connection'; path: string; type: ConnectionTypeName };

export type NewKind = NewRequest['kind'];

export type NewResult =
    | { ok: true; files: Record<string, string> }
    | { ok: false; reason: 'there' }
    | { ok: false; reason: 'misplaced'; where: string }
    | { ok: false; reason: 'invalid'; issues: TreeIssue[] };

type InWorkspace = Exclude<RepoPlace, { kind: 'repository' }>;
type FlowFolder = Extract<RepoPlace, { kind: 'folder' }>;
type ScriptFolder = Extract<RepoPlace, { kind: 'scriptFolder' }>;

type PlaceOf = {
    workspace: RepoPlace;
    project: InWorkspace;
    connection: InWorkspace;
    flow: FlowFolder;
    folder: FlowFolder | ScriptFolder;
    script: ScriptFolder;
};

const inside = (place: FlowFolder | ScriptFolder, name: string) =>
    [
        place.workspace,
        'projects',
        place.project,
        ...(place.kind === 'folder' ? ['flows', ...place.folders] : ['scripts', ...place.path.split('/').filter(Boolean)]),
        name,
    ].join('/');

type Kind<K extends NewKind> = {
    at: (place: PlaceOf[K], name: string) => string;
    file: (path: string) => string;
    where: string;
    text: (entry: RepoEntry, request: Extract<NewRequest, { kind: K }>) => string | undefined;
};

const id = () => crypto.randomUUID();

const KINDS: { [K in NewKind]: Kind<K> } = {
    workspace: {
        at: (_place, name) => name,
        file: path => `${path}/workspace.yaml`,
        where: '<workspace>/workspace.yaml, at the top of the repository',
        text: entry => (entry.kind === 'workspace' ? workspaceToYaml() : undefined),
    },
    project: {
        at: (place, name) => `${place.workspace}/projects/${name}`,
        file: path => `${path}/project.yaml`,
        where: '<workspace>/projects/<project>/project.yaml',
        text: entry => (entry.kind === 'project' ? projectToYaml({ id: id(), description: '' }) : undefined),
    },
    flow: {
        at: (place, name) => repoPath.flow(place.workspace, place.project, place.folders, name),
        file: path => path,
        where: '<workspace>/projects/<project>/flows/[<folder>/…]<name>.flow.yaml',
        text: entry => (entry.kind === 'flow' ? repoFlowToYaml(newFlowFile(entry.name, id())) : undefined),
    },
    folder: {
        at: inside,
        file: path => `${path}/.gitkeep`,
        where: '<workspace>/projects/<project>/flows/<folder>[/…] or <workspace>/projects/<project>/scripts/<folder>[/…]',
        text: entry => (entry.kind === 'folder' || entry.kind === 'scriptFolder' ? '' : undefined),
    },
    script: {
        at: (place, name) => repoPath.script(place.workspace, place.project, [place.path, name].filter(Boolean).join('/')),
        file: path => path,
        where: '<workspace>/projects/<project>/scripts/[<folder>/…]<name>.ts',
        text: entry => (entry.kind === 'script' ? NEW_SCRIPT : undefined),
    },
    connection: {
        at: (place, name) => repoPath.connection(place.workspace, name),
        file: path => path,
        where: '<workspace>/connections/<name>.yaml',
        text: (entry, { type }) => (entry.kind === 'connection' ? connectionToYaml({ id: id(), type }) : undefined),
    },
};

export const NEW_KINDS = Object.keys(KINDS) as NewKind[];

export const isNewKind = (kind: string): kind is NewKind => kind in KINDS;

export const newRepoPath = <K extends NewKind>(kind: K, place: PlaceOf[K], name: string): string =>
    (KINDS[kind] as Kind<K>).at(place, name);

export const newRepoFile = (request: Pick<NewRequest, 'kind' | 'path'>): string => KINDS[request.kind].file(request.path);

export function newRepoFiles(request: NewRequest, files: Record<string, string>): NewResult {
    const kind = KINDS[request.kind] as Kind<NewKind>;
    const path = kind.file(request.path);
    const entry = repoEntry(path);
    const text = kind.text(entry, request);
    if (text === undefined || !('workspace' in entry)) {
        return { ok: false, reason: 'misplaced', where: kind.where };
    }
    if (request.kind === 'folder' ? Object.keys(files).some(p => p.startsWith(`${request.path}/`)) : path in files) {
        return { ok: false, reason: 'there' };
    }
    if (entry.kind === 'workspace' && !HANDLE.test(entry.workspace)) {
        const message = `The workspace name "${entry.workspace}" is not a handle: lowercase letters (a-z), digits and hyphens, at most 40.`;
        return { ok: false, reason: 'invalid', issues: [{ path, message }] };
    }
    const made = {
        [path]: text,
        ...(entry.kind === 'workspace' && !('.gitattributes' in files) ? { '.gitattributes': GITATTRIBUTES } : {}),
    };
    // an invalid folder name above the file is reported on the folder's path
    const issues = validateWorkspaceTree({ workspace: entry.workspace, files: { ...files, ...made } }).errors.filter(
        i => i.path === path || path.startsWith(`${i.path}/`),
    );
    return issues.length > 0 ? { ok: false, reason: 'invalid', issues } : { ok: true, files: made };
}
