import * as vscode from 'vscode';
import type { TreeIssue } from '@flowtinus/core';
import type { Trees } from './tree';

const VALIDATE_AFTER_MS = 300;

// a rename made outside VS Code is not rewritten: flowtinus mv rewrites it after the fact
const RENAMED_OUTSIDE_HINT = ' If it was renamed outside VS Code, run flowtinus mv <old path> <new path> to rewrite what names it.';

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The 0-based line of an issue: the core's when it gives one, or the YAML parser's; else the line of the first id the message names (a node,
 * a schedule, a webhook: `id: <it>`); else the first line.
 */
export function issueLine(issue: TreeIssue, text: string | undefined): number {
    if (issue.line !== undefined) {
        return Math.max(0, issue.line - 1);
    }
    const yamlLine = /at line (\d+)/.exec(issue.message);
    if (yamlLine) {
        return Number(yamlLine[1]) - 1;
    }
    if (text === undefined) {
        return 0;
    }
    const named = [...issue.message.matchAll(/"([^"\n]+)"|(?:Schedule|Webhook) (\S+?):?(?:\s|$)/g)].map(m => m[1] ?? m[2]!);
    const lines = text.split('\n');
    for (const id of named) {
        const pattern = new RegExp(`^\\s*(?:-\\s+)?id:\\s*['"]?${escaped(id)}['"]?\\s*$`);
        const at = lines.findIndex(line => pattern.test(line));
        if (at >= 0) {
            return at;
        }
    }
    return 0;
}

/** Problems: the tree's issues, validated a moment after the last change (the index re-checks only the files changed) */
export class Diagnostics implements vscode.Disposable {
    private readonly collection = vscode.languages.createDiagnosticCollection('flowtinus');
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly trees: Trees) {}

    soon(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.now(), VALIDATE_AFTER_MS);
    }

    now(): void {
        clearTimeout(this.timer);
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const tree of this.trees.all()) {
            const { errors, warnings } = tree.issues();
            const add = (issue: TreeIssue, severity: vscode.DiagnosticSeverity) => {
                const fsPath = tree.fsPath(issue.path);
                const line = issueLine(issue, tree.text(issue.path));
                const diagnostic = new vscode.Diagnostic(
                    new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
                    issue.message.endsWith('which is not in the workspace.') ? issue.message + RENAMED_OUTSIDE_HINT : issue.message,
                    severity,
                );
                diagnostic.source = 'flowtinus';
                byFile.set(fsPath, [...(byFile.get(fsPath) ?? []), diagnostic]);
            };
            errors.forEach(issue => add(issue, vscode.DiagnosticSeverity.Error));
            warnings.forEach(issue => add(issue, vscode.DiagnosticSeverity.Warning));
        }
        this.collection.clear();
        for (const [fsPath, diagnostics] of byFile) {
            this.collection.set(vscode.Uri.file(fsPath), diagnostics);
        }
    }

    dispose(): void {
        clearTimeout(this.timer);
        this.collection.dispose();
    }
}
