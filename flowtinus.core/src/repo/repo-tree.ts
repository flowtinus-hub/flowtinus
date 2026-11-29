import { parse, parseDocument, visit } from 'yaml';
import { startConfig } from '../components/built-in/start';
import { START } from '#engine/constants';
import { toExecutableFlow } from '../flows/flow-file';
import { flowResources } from '../flows/flow-resources';
import { fileNameIssue, nameKey, REPO_PATH_MAX, type NameKind } from '../names/file-name';
import { handleOf, handleTakenMessage } from '../names/handle';
import { relativeImports, scriptImport, scriptPathIssue } from '../scripts/script-path';
import { cronError, type TriggerKind } from '../triggers/triggers';
import { flowCalls, flowScriptUses, scriptLinks } from '../validation/flow-dependencies';
import { connectionFromYaml, isRepoId, projectFromYaml, repoFlowFromYaml, workspaceFromYaml, type RepoFileResult, type RepoFlow } from './repo-files';
import { repoEntry, type RepoEntry } from './repo-layout';
import { REPO_SCHEMAS } from './repo-schemas';

// none without a server (the CLI): the warnings only a server can give are left out
export type RepoEnvironment = { connections: string[]; secrets: string[]; variables: string[] };

export type WorkspaceTree = {
    workspace: string;
    files: Record<string, string>;
    environment?: RepoEnvironment;
    archivedProjects?: string[];
};

export type TreeIssue = { path: string; message: string; line?: number };

export type TreeValidation = { errors: TreeIssue[]; warnings: TreeIssue[] };

export type RepoFileFacts = {
    path: string;
    entry: RepoEntry;
    // of a flow, a project or a connection, kept when its reader refuses the file
    id?: string;
    name?: string;
    triggers: { kind: TriggerKind; id: string }[];
    // the import path a script is found by
    script?: string;
    references: {
        connections: { nodeId: string; id: string }[];
        flows: { nodeId: string; id: string }[];
        scripts: { nodeId: string; path: string }[];
        imports: string[];
    };
};

export type RepoFileValidation = TreeValidation & { facts: RepoFileFacts };

type Schema = { properties?: Record<string, Schema>; additionalProperties?: boolean; items?: Schema };

const schemaOf = (file: string) => REPO_SCHEMAS.find(s => s.file === file)!.schema as Schema;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function yamlOf(text: string): unknown {
    try {
        return parse(text);
    } catch {
        return undefined;
    }
}

function unknownKeys(value: unknown, schema: Schema, at = ''): string[] {
    if (Array.isArray(value)) {
        return schema.items ? value.flatMap((item, i) => unknownKeys(item, schema.items!, `${at}[${i}]`)) : [];
    }
    if (!isObject(value) || !schema.properties) {
        return [];
    }
    return Object.entries(value).flatMap(([key, item]) => {
        const path = at ? `${at}.${key}` : key;
        const inner = schema.properties![key];
        return inner ? unknownKeys(item, inner, path) : schema.additionalProperties === false ? [path] : [];
    });
}

export const unknownKeyErrors = (text: string, schema: string): string[] =>
    unknownKeys(yamlOf(text), schemaOf(schema)).map(key => `Unknown key "${key}".`);

export function hasComment(text: string): boolean {
    const doc = parseDocument(text);
    let found = Boolean(doc.commentBefore || doc.comment);
    visit(doc, (_key, node) => {
        const { commentBefore, comment } = node as { commentBefore?: string | null; comment?: string | null };
        if (commentBefore || comment) {
            found = true;
            return visit.BREAK;
        }
        return undefined;
    });
    return found;
}

function relativeImportTarget(workspace: string, from: string, specifier: string): string | null {
    const parts = from.split('/').slice(0, -1);
    for (const part of specifier.replace(/\.(ts|js)$/, '').split('/')) {
        if (part === '..') {
            if (parts.pop() === undefined) {
                return null;
            }
        } else if (part !== '.') {
            parts.push(part);
        }
    }
    const entry = repoEntry(`${parts.join('/')}.ts`);
    return entry.kind === 'script' && entry.workspace === workspace ? scriptImport(workspace, handleOf(entry.project), entry.path) : null;
}

/** a script's relative imports, each with the @w/... path of the script of its workspace it points at, or none */
export function relativeScriptImports(path: string, text: string): { specifier: string; line: number; target: string | null }[] {
    const entry = repoEntry(path);
    if (entry.kind !== 'script') {
        return [];
    }
    return relativeImports(text).map(({ specifier, line }) => ({
        specifier,
        line,
        target: relativeImportTarget(entry.workspace, path, specifier),
    }));
}

export function validateRepoFile(path: string, text: string, environment?: RepoEnvironment): RepoFileValidation {
    const entry = repoEntry(path);
    const errors: TreeIssue[] = [];
    const warnings: TreeIssue[] = [];
    const facts: RepoFileFacts = { path, entry, triggers: [], references: { connections: [], flows: [], scripts: [], imports: [] } };
    const read = <T>(result: RepoFileResult<T>, schema: string): T | undefined => {
        if (!result.ok) {
            errors.push(...result.errors.map(message => ({ path, message })));
            return undefined;
        }
        errors.push(...unknownKeyErrors(text, schema).map(message => ({ path, message })));
        return result.value;
    };
    const identify = () => {
        const data = yamlOf(text);
        const id = isObject(data) && typeof data.id === 'string' && data.id !== '' ? data.id : undefined;
        if (id !== undefined && !isRepoId(id)) {
            errors.push({ path, message: `The id "${id}" is not a UUID in lower case.` });
        }
        facts.id = id;
    };
    const checkName = (where: string, name: string, kind: NameKind) => {
        const issue = fileNameIssue(name, kind);
        if (issue) {
            errors.push({ path: where, message: `The ${kind} name "${name}" is not valid: ${issue}.` });
        }
    };
    const checkScriptPath = (scriptPath: string) => {
        const issue = scriptPathIssue(scriptPath);
        if (issue) {
            errors.push({ path, message: `The script path "${scriptPath}" is not valid: ${issue}` });
        }
    };
    const checkTriggers = ({ flow, schedules, webhooks }: RepoFlow) => {
        const all = [...schedules.map(t => ['schedule', t] as const), ...webhooks.map(t => ['webhook', t] as const)];
        const seen = new Set<string>();
        for (const [kind, { id }] of all) {
            if (seen.has(id)) {
                errors.push({ path, message: `The ${kind} id "${id}" is used more than once in this file.` });
            }
            seen.add(id);
            if (!isRepoId(id)) {
                errors.push({ path, message: `The ${kind} id "${id}" is not a UUID in lower case.` });
            }
            facts.triggers.push({ kind, id });
        }
        const start = startConfig(flow.nodes.find(n => n.type === START)?.config ?? {});
        for (const { id, cron, timezone, parameters, input } of schedules) {
            const issue = cronError(cron, timezone);
            if (issue) {
                errors.push({ path, message: `Schedule ${id}: ${issue}` });
            }
            for (const name of Object.keys(parameters).filter(name => !start.parameters.some(p => p.name === name))) {
                warnings.push({ path, message: `Schedule ${id} gives the parameter "${name}", which the Start does not declare.` });
            }
            if (input !== undefined && !start.acceptsInput) {
                warnings.push({ path, message: `Schedule ${id} gives an input, which the Start does not take.` });
            }
        }
    };

    if ('project' in entry) {
        checkName(`${entry.workspace}/projects/${entry.project}`, entry.project, 'project');
    }
    if ('folders' in entry) {
        entry.folders.forEach((folder, i) =>
            checkName([entry.workspace, 'projects', entry.project, 'flows', ...entry.folders.slice(0, i + 1)].join('/'), folder, 'folder'),
        );
    }
    if (path.length > REPO_PATH_MAX) {
        errors.push({
            path,
            message: `The path has ${path.length} characters (at most ${REPO_PATH_MAX}), too long for a clone on Windows.`,
        });
    }

    if (entry.kind === 'workspace') {
        read(workspaceFromYaml(text), 'workspace.schema.json');
    } else if (entry.kind === 'connection') {
        facts.name = entry.name;
        checkName(path, entry.name, 'connection');
        const connection = read(connectionFromYaml(text), 'connection.schema.json');
        identify();
        if (connection && environment && !environment.connections.includes(connection.id)) {
            warnings.push({ path, message: `The connection "${entry.name}" is not configured on this server.` });
        }
    } else if (entry.kind === 'project') {
        facts.name = entry.project;
        read(projectFromYaml(text), 'project.schema.json');
        identify();
    } else if (entry.kind === 'flow') {
        facts.name = entry.name;
        checkName(path, entry.name, 'flow');
        const repoFlow = read(repoFlowFromYaml(text, entry.name), 'flow.schema.json');
        identify();
        if (repoFlow) {
            const { flow } = repoFlow;
            checkTriggers(repoFlow);
            if (hasComment(text)) {
                warnings.push({
                    path,
                    message: "It has a comment, which the app's next save drops: a node's notes keep what a comment would.",
                });
            }
            const executable = toExecutableFlow(flow, entry.project);
            facts.references.flows = flowCalls([executable]).map(c => ({ nodeId: c.nodeId, id: c.to }));
            facts.references.scripts = flowScriptUses([executable]).map(u => ({ nodeId: u.nodeId, path: u.path }));
            facts.references.connections = flow.nodes.flatMap(node =>
                flowResources({ ...flow, nodes: [node] }).connectionIds.map(id => ({ nodeId: node.id, id })),
            );
            if (environment) {
                const { secrets, variables } = flowResources(flow);
                for (const name of secrets.filter(name => !environment.secrets.includes(name))) {
                    warnings.push({ path, message: `The secret "${name}" has no value on this server.` });
                }
                for (const name of variables.filter(name => !environment.variables.includes(name))) {
                    warnings.push({ path, message: `The variable "${name}" has no value on this server.` });
                }
            }
        }
    } else if (entry.kind === 'script') {
        checkScriptPath(entry.path);
        const script = scriptImport(entry.workspace, handleOf(entry.project), entry.path);
        facts.script = script;
        facts.references.imports = scriptLinks([{ path: script, content: text }]).map(link => link.to);
        for (const { specifier, line, target } of relativeScriptImports(path, text)) {
            const instead = target
                ? `"${target}"`
                : `a script of this workspace by its ${scriptImport(entry.workspace, '<project>', '<path>')} path`;
            errors.push({
                path,
                line,
                message: `It imports "${specifier}" by a relative path, which fails when the script runs: import ${instead} instead.`,
            });
        }
    } else if (entry.kind === 'scriptFolder') {
        checkScriptPath(entry.path);
    } else if (entry.kind === 'unknown') {
        warnings.push({ path, message: 'It is not part of the repository format: it is left out.' });
    }
    return { errors, warnings, facts };
}

export function validateTreeFacts({
    workspace,
    facts,
    archivedProjects = [],
}: {
    workspace: string;
    facts: RepoFileFacts[];
    archivedProjects?: string[];
}): TreeValidation {
    const errors: TreeIssue[] = [];
    const warnings: TreeIssue[] = [];
    const paths = new Set(facts.map(f => f.path));

    const seen = new Map<string, string>();
    const clashed = new Set<string>();
    const checkCase = (path: string) => {
        const parts = path.split('/');
        for (let i = 1; i <= parts.length; i++) {
            const prefix = parts.slice(0, i).join('/');
            const other = seen.get(nameKey(prefix));
            if (other === undefined) {
                seen.set(nameKey(prefix), prefix);
            } else if (other !== prefix && !clashed.has(prefix)) {
                clashed.add(prefix);
                const how = prefix.normalize('NFC') === other.normalize('NFC') ? 'Unicode normalization' : 'case';
                errors.push({ path: prefix, message: `It differs only in ${how} from "${other}".` });
            }
        }
    };
    const ids = { connection: new Map<string, string>(), project: new Map<string, string>(), flow: new Map<string, string>() };
    const triggers = new Map<string, string>();
    const scripts = new Map<string, string>();
    const projects = new Set<string>();
    for (const { path, entry, id, triggers: own, script } of facts) {
        checkCase(path);
        if ('project' in entry) {
            projects.add(entry.project);
        }
        if (id !== undefined && (entry.kind === 'connection' || entry.kind === 'project' || entry.kind === 'flow')) {
            const first = ids[entry.kind].get(id);
            if (first === undefined) {
                ids[entry.kind].set(id, path);
            } else {
                errors.push({ path, message: `The id "${id}" is also in ${first}.` });
            }
        }
        for (const { kind, id } of own) {
            const first = triggers.get(id);
            if (first === undefined) {
                triggers.set(id, path);
            } else if (first !== path) {
                errors.push({ path, message: `The ${kind} id "${id}" is also in ${first}.` });
            }
        }
        if (script !== undefined) {
            scripts.set(script, path);
        }
    }

    const workspaceFile = `${workspace}/workspace.yaml`;
    if (!paths.has(workspaceFile)) {
        errors.push({ path: workspaceFile, message: 'The workspace has no workspace.yaml.' });
    }
    if (!paths.has('.gitattributes')) {
        warnings.push({
            path: '.gitattributes',
            message: 'The repository has no .gitattributes: a clone on Windows may get CRLF line endings.',
        });
    }
    for (const project of projects) {
        const path = `${workspace}/projects/${project}/project.yaml`;
        if (!paths.has(path)) {
            errors.push({ path, message: 'The project has no project.yaml (it holds its id).' });
        }
    }
    const holders = new Map(archivedProjects.map(name => [handleOf(name), { name, archived: true }]));
    for (const project of projects) {
        const handle = handleOf(project);
        const holder = holders.get(handle);
        if (fileNameIssue(project, 'project')) {
            continue;
        }
        if (!holder) {
            holders.set(handle, { name: project, archived: false });
        } else if (holder.archived || nameKey(holder.name) !== nameKey(project)) {
            errors.push({ path: `${workspace}/projects/${project}`, message: handleTakenMessage(project, holder) });
        }
    }
    for (const { path, references } of facts) {
        for (const call of references.flows.filter(c => !ids.flow.has(c.id))) {
            errors.push({ path, message: `Node "${call.nodeId}" calls the flow "${call.id}", which is not in the workspace.` });
        }
        for (const use of references.scripts.filter(u => !scripts.has(u.path))) {
            errors.push({ path, message: `Node "${use.nodeId}" uses the script "${use.path}", which is not in the workspace.` });
        }
        for (const use of references.connections.filter(c => !ids.connection.has(c.id))) {
            errors.push({
                path,
                message: `Node "${use.nodeId}" uses the connection "${use.id}", which is not declared in ${workspace}/connections.`,
            });
        }
    }
    for (const { path, references } of facts) {
        for (const to of references.imports.filter(to => !scripts.has(to))) {
            errors.push({ path, message: `It imports the script "${to}", which is not in the workspace.` });
        }
    }
    return { errors, warnings };
}

// in tree order: a changed file keeps its place, an added one comes last, as in WorkspaceTree.files
export type TreeIndex = {
    issues(): TreeValidation;
    // a file added or changed
    change(path: string, text: string): void;
    remove(path: string): void;
    // on a bulk change: a checkout, a pull, a merge, many files at once
    rebuild(tree: WorkspaceTree): void;
};

export function treeIndex(initial: WorkspaceTree): TreeIndex {
    let tree = initial;
    const results = new Map<string, RepoFileValidation>();
    const change = (path: string, text: string) => {
        if (path === '.gitattributes' || path.startsWith(`${tree.workspace}/`)) {
            results.set(path, validateRepoFile(path, text, tree.environment));
        }
    };
    const rebuild = (next: WorkspaceTree) => {
        tree = next;
        results.clear();
        for (const [path, text] of Object.entries(next.files)) {
            change(path, text);
        }
    };
    rebuild(initial);
    return {
        change,
        rebuild,
        remove(path) {
            results.delete(path);
        },
        issues() {
            const files = [...results.values()];
            const cross = validateTreeFacts({
                workspace: tree.workspace,
                facts: files.map(r => r.facts),
                archivedProjects: tree.archivedProjects,
            });
            // a project's or a folder's name issue comes from each of its files: the tree gives it once
            const once = (issues: TreeIssue[][]) => {
                const given = new Set<string>();
                return issues.flatMap(own => {
                    const fresh = own.filter(i => !given.has(JSON.stringify(i)));
                    own.forEach(i => given.add(JSON.stringify(i)));
                    return fresh;
                });
            };
            return {
                errors: [...once(files.map(r => r.errors)), ...cross.errors],
                warnings: [...once(files.map(r => r.warnings)), ...cross.warnings],
            };
        },
    };
}

export const validateWorkspaceTree = (tree: WorkspaceTree): TreeValidation => treeIndex(tree).issues();
