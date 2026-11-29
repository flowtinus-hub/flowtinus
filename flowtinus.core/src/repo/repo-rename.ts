import { isMap, isScalar, isSeq, parseDocument, type Document, type Scalar } from 'yaml';
import { scriptInvoker } from '../components/built-in/script-invoker';
import { COMPONENT_TYPE } from '#components/component-types';
import { DYNAMIC_TARGET } from '../components/dynamic-target';
import { componentSettings } from '../components/settings';
import { handleOf } from '../names/handle';
import { scriptImport, scriptImportPrefix, scriptImportSpans } from '../scripts/script-path';
import { inputTypeRef } from '../scripts/type-shape';
import { repoEntry } from './repo-layout';
import type { TreeIssue } from './repo-tree';

export type TextReplacement = { start: number; end: number; text: string };

// offsets into the file's text as it is in the files given to repoRename
export type RepoFileEdit = { path: string; replacements: TextReplacement[] };

export type RepoRename =
    | {
          ok: true;
          // true when the rename was already made (by another tool): only the references are rewritten
          made: boolean;
          moves: { from: string; to: string }[];
          // the paths are the files' as they are in the files given
          edits: RepoFileEdit[];
          warnings: TreeIssue[];
      }
    | { ok: false; error: string };

export const WORKSPACE_RENAME_REFUSED =
    'A workspace folder is not renamed: a workspace has no id, so every environment this is promoted to would refuse ' +
    'this commit and every one after it (its workspace has no workspace.yaml) until the folder has its old name back.';

export function applyReplacements(text: string, replacements: TextReplacement[]): string {
    return [...replacements].sort((a, b) => b.start - a.start).reduce((out, r) => out.slice(0, r.start) + r.text + out.slice(r.end), text);
}

const under = (path: string, folder: string) => path.startsWith(`${folder}/`);

const trimmed = (path: string) =>
    path
        .replaceAll('\\', '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+|\/+$/g, '');

// the @w/ path of a script, or the prefix of a script folder's or a project's scripts (no trailing slash)
function scriptLocation(path: string, folder: boolean): string | undefined {
    const [workspace, area, project, section, ...rest] = path.split('/');
    if (!workspace || area !== 'projects' || !project) {
        return undefined;
    }
    const scripts = scriptImportPrefix(workspace, handleOf(project)).slice(0, -1);
    if (section === undefined || (section === 'scripts' && rest.length === 0)) {
        return folder ? scripts : undefined;
    }
    if (section !== 'scripts') {
        return undefined;
    }
    const inside = rest.join('/');
    if (folder) {
        return `${scripts}/${inside}`;
    }
    return inside.endsWith('.ts') ? scriptImport(workspace, handleOf(project), inside.slice(0, -'.ts'.length)) : undefined;
}

const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)(?:`|\$\{)/g;

const stringLiterals = (code: string) =>
    [...code.matchAll(LITERAL)].map(m => ({ start: m.index + 1, value: m[1] ?? m[2] ?? m[3] ?? '' })).filter(l => l.value !== '');

const segments = (path: string) => path.split('/').filter(Boolean);

const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

type Rewrite = {
    moved(path: string): string | undefined;
    // a literal of a dynamic path that may name the old location
    suspect(literal: string): boolean;
    old: string;
};

const dynamicWarning = (who: string, literal: string, old: string) =>
    `${who} has the text "${literal}", which may be part of a script path to ${old}: a dynamic path is not rewritten, check it.`;

function codeChanges(code: string, rewrite: Rewrite): { replacements: TextReplacement[]; suspects: { start: number; value: string }[] } {
    const spans = scriptImportSpans(code);
    const replacements = spans.flatMap(s => {
        const to = rewrite.moved(s.path);
        return to === undefined ? [] : [{ start: s.start, end: s.end, text: to }];
    });
    const imports = new Set(spans.map(s => s.start));
    const suspects = stringLiterals(code).filter(l => !imports.has(l.start) && rewrite.suspect(l.value));
    return { replacements, suspects };
}

function scriptEdits(path: string, text: string, rewrite: Rewrite) {
    const { replacements, suspects } = codeChanges(text, rewrite);
    const warnings = suspects.map(s => ({ path, line: lineAt(text, s.start), message: dynamicWarning('It', s.value, rewrite.old) }));
    return { replacements, warnings };
}

type ScalarChange = { at: (string | number)[]; node: Scalar; value: string; targeted: TextReplacement[] };

const valueOf = (doc: Document, at: (string | number)[]) => doc.getIn(at);

function flowEdits(path: string, text: string, rewrite: Rewrite) {
    const warnings: TreeIssue[] = [];
    const doc = parseDocument(text);
    if (doc.errors.length > 0) {
        warnings.push({ path, message: 'It is not valid YAML, so its script paths were not checked: check them.' });
        return { replacements: [], warnings };
    }
    const nodes = doc.get('nodes', true);
    if (!isSeq(nodes)) {
        return { replacements: [], warnings };
    }
    const changes: ScalarChange[] = [];
    const scalarAt = (at: (string | number)[]) => {
        const node = doc.getIn(at, true);
        return isScalar(node) && typeof node.value === 'string' && node.range ? (node as Scalar<string>) : undefined;
    };
    const source = (node: Scalar) => ({ start: node.range![0], src: text.slice(node.range![0], node.range![1]) });
    const ref = (at: (string | number)[]) => {
        const node = scalarAt(at);
        const target = node ? inputTypeRef(node.value) : null;
        const to = target ? rewrite.moved(target.path) : undefined;
        if (!node || !target || to === undefined) {
            return;
        }
        const { start, src } = source(node);
        const i = src.indexOf(`${target.path}#`);
        changes.push({
            at,
            node,
            value: `${to}#${target.name}`,
            targeted: i < 0 ? [] : [{ start: start + i, end: start + i + target.path.length, text: to }],
        });
    };
    const warn = (who: string, node: Scalar<string>, literals: { value: string }[]) => {
        const { start, src } = source(node);
        for (const { value } of literals) {
            const i = src.indexOf(value);
            warnings.push({ path, line: lineAt(text, i < 0 ? start : start + i), message: dynamicWarning(who, value, rewrite.old) });
        }
    };
    nodes.items.forEach((item, i) => {
        if (!isMap(item)) {
            return;
        }
        const type = String(item.get('type'));
        const who = `Node "${String(item.get('id'))}"`;
        const config = ['nodes', i, 'config'];
        for (const field of componentSettings(type).filter(f => f.kind === 'script-type')) {
            ref([...config, field.key]);
        }
        if (type === scriptInvoker.type) {
            ref([...config, 'function']);
            if (doc.getIn([...config, 'function']) === DYNAMIC_TARGET) {
                const value = [...config, 'functionPath', 'value'];
                const node = scalarAt(value);
                if (doc.getIn([...config, 'functionPath', 'expression']) === false) {
                    ref(value);
                } else if (node) {
                    warn(
                        who,
                        node,
                        stringLiterals(node.value).filter(l => rewrite.suspect(l.value)),
                    );
                }
            }
        }
        if (type === COMPONENT_TYPE.typescript) {
            const at = [...config, 'code'];
            const node = scalarAt(at);
            if (!node) {
                return;
            }
            const inValue = codeChanges(node.value, rewrite);
            warn(who, node, inValue.suspects);
            if (inValue.replacements.length > 0) {
                const { start, src } = source(node);
                changes.push({
                    at,
                    node,
                    value: applyReplacements(node.value, inValue.replacements),
                    targeted: codeChanges(src, rewrite).replacements.map(r => ({ ...r, start: start + r.start, end: start + r.end })),
                });
            }
        }
    });
    const exact = (replacements: TextReplacement[]) => {
        const after = parseDocument(applyReplacements(text, replacements));
        return after.errors.length === 0 && changes.every(c => valueOf(after, c.at) === c.value);
    };
    const targeted = changes.flatMap(c => c.targeted);
    if (exact(targeted)) {
        return { replacements: targeted, warnings };
    }
    // a value with escapes or folded lines: the whole scalar is written again, as a JSON string
    const whole = changes.map(({ node, value }) => {
        const [start, end] = node.range!;
        return { start, end, text: JSON.stringify(value) + (text.slice(start, end).endsWith('\n') ? '\n' : '') };
    });
    if (!exact(whole)) {
        throw new Error(`${path}: the script paths could not be rewritten.`);
    }
    return { replacements: whole, warnings };
}

export function repoRename(files: Record<string, string>, fromPath: string, toPath: string): RepoRename {
    const from = trimmed(fromPath);
    const to = trimmed(toPath);
    if (from === '' || to === '') {
        return { ok: false, error: 'A rename names a path inside the repository.' };
    }
    if (from === to) {
        return { ok: false, error: `${from} already has that name.` };
    }
    if (under(to, from)) {
        return { ok: false, error: `${from} cannot move inside itself.` };
    }
    const inside = (root: string) => Object.keys(files).filter(p => p === root || under(p, root));
    const before = inside(from);
    const after = inside(to);
    if (before.length > 0 && after.length > 0) {
        return { ok: false, error: `${to} already exists.` };
    }
    if (before.length === 0 && after.length === 0) {
        return { ok: false, error: `There is nothing at ${from}.` };
    }
    const made = before.length === 0;
    const folder = made ? after.some(p => p !== to) : before.some(p => p !== from);
    const [workspace] = from.split('/');
    const [toWorkspace] = to.split('/');
    const isWorkspace = (name: string) => files[`${name}/workspace.yaml`] !== undefined;
    if (folder && !from.includes('/') && (isWorkspace(from) || (made && isWorkspace(to)))) {
        return { ok: false, error: WORKSPACE_RENAME_REFUSED };
    }
    if (workspace !== toWorkspace && isWorkspace(workspace!)) {
        return { ok: false, error: `${from} and ${to} are in two workspaces: a rename keeps a file in its workspace.` };
    }

    const was = (path: string) => (made && (path === to || under(path, to)) ? from + path.slice(to.length) : path);
    const old = scriptLocation(from, folder);
    const renamed = scriptLocation(to, folder);
    const edits: RepoFileEdit[] = [];
    const warnings: TreeIssue[] = [];
    if (old !== undefined && renamed !== undefined && old !== renamed) {
        const oldSegments = segments(old);
        const rewrite: Rewrite = {
            old,
            moved: path => ((folder ? under(path, old) : path === old) ? renamed + path.slice(old.length) : undefined),
            suspect: literal => {
                const named = segments(literal.split('#')[0]!);
                // "@w" alone names no workspace: every script path starts with it
                return named.length > 1 && named.slice(0, oldSegments.length).every((s, i) => s === oldSegments[i]);
            },
        };
        for (const [path, text] of Object.entries(files)) {
            const kind = was(path).startsWith(`${workspace}/`) ? repoEntry(was(path)).kind : undefined;
            const found =
                kind === 'flow' ? flowEdits(path, text, rewrite) : kind === 'script' ? scriptEdits(path, text, rewrite) : undefined;
            if (!found) {
                continue;
            }
            if (found.replacements.length > 0) {
                edits.push({ path, replacements: found.replacements });
            }
            warnings.push(...found.warnings);
        }
    }
    const moves = made ? [] : before.map(path => ({ from: path, to: to + path.slice(from.length) }));
    return { ok: true, made, moves, edits, warnings };
}
