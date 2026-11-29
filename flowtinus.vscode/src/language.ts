import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { COMPONENT_TYPE, componentSettings, repoEntry } from '@flowtinus/core';
import type { Named, RepoTree, Trees } from './tree';

// the keys of a flow's config that hold a connection's id (each component's connection settings) or a flow's
const CONNECTION_KEYS = new Set(
    Object.values(COMPONENT_TYPE).flatMap(type =>
        componentSettings(type).flatMap(setting => (setting.kind === 'connection' ? [setting.key ?? 'connection'] : [])),
    ),
);
const FLOW_KEY = 'flowId';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

// the files of the tree that are text in VS Code: flows (opened as text), connections, project.yaml, workspace.yaml
const TEXT_KINDS = new Set(['flow', 'connection', 'project', 'workspace']);

function treeFile(trees: Trees, document: vscode.TextDocument): { tree: RepoTree; workspace: string } | undefined {
    const at = trees.at(document.uri.fsPath);
    const entry = at && repoEntry(at.path);
    return at && entry && TEXT_KINDS.has(entry.kind) && 'workspace' in entry ? { tree: at.tree, workspace: entry.workspace } : undefined;
}

const where = (named: Named) =>
    named.kind === 'flow' ? [named.project, ...named.folders].join('/') : named.kind === 'connection' ? named.type : named.path;

function describe(named: Named): vscode.MarkdownString {
    const kind = { flow: 'Flow', project: 'Project', connection: 'Connection' }[named.kind];
    const text = new vscode.MarkdownString();
    text.appendMarkdown(`**${kind}** `);
    text.appendText(named.name);
    text.appendMarkdown('\n\n');
    text.appendText(named.kind === 'connection' ? `${named.type}, ${named.path}` : named.path);
    return text;
}

/** completions of ids (a flow, a connection, a fresh one for `id:`) and the name behind an id on hover */
export function registerLanguage(trees: Trees): vscode.Disposable {
    const selector: vscode.DocumentSelector = [{ language: 'yaml' }, { pattern: '**/*.yaml' }];
    const completions = vscode.languages.registerCompletionItemProvider(
        selector,
        {
            provideCompletionItems(document, position) {
                const file = treeFile(trees, document);
                const line = document.lineAt(position.line).text.slice(0, position.character);
                const match = /^\s*(?:-\s+)?([\w$]+):\s*['"]?([\w-]*)$/.exec(line);
                if (!file || !match) {
                    return undefined;
                }
                const [, key, typed] = match as unknown as [string, string, string];
                const range = new vscode.Range(position.line, position.character - typed.length, position.line, position.character);
                if (key === 'id' && typed === '') {
                    const item = new vscode.CompletionItem('a new id', vscode.CompletionItemKind.Value);
                    item.insertText = randomUUID();
                    item.detail = 'A fresh UUID';
                    item.range = range;
                    return [item];
                }
                const kind = key === FLOW_KEY ? 'flow' : CONNECTION_KEYS.has(key) ? 'connection' : undefined;
                if (!kind) {
                    return undefined;
                }
                return file.tree
                    .named(file.workspace)
                    .filter(named => named.kind === kind)
                    .map(named => {
                        const item = new vscode.CompletionItem(
                            { label: named.name, description: where(named) },
                            kind === 'flow' ? vscode.CompletionItemKind.Reference : vscode.CompletionItemKind.Value,
                        );
                        item.insertText = named.id;
                        item.filterText = `${named.name} ${named.id}`;
                        item.detail = named.id;
                        item.documentation = describe(named);
                        item.range = range;
                        return item;
                    });
            },
        },
        ':',
        ' ',
    );
    const hovers = vscode.languages.registerHoverProvider(selector, {
        provideHover(document, position) {
            const file = treeFile(trees, document);
            const range = file && document.getWordRangeAtPosition(position, UUID);
            const named = range && file.tree.find(file.workspace, document.getText(range));
            return named ? new vscode.Hover(describe(named), range) : undefined;
        },
    });
    return vscode.Disposable.from(completions, hovers);
}
