import * as vscode from 'vscode';
import { EXTENSION_CONTRACT_VERSION, LOCAL_ENVIRONMENT, repoEntry } from '@flowtinus/core';
import { gitOutput } from '@flowtinus/core/disk';
import { ADMIN, refused, type Answer } from './api';
import type { RepoTree } from './tree';

/*
 * The local server (#85) running on the same clone: Run, a run's results and its cancel, the last run, the Calls list,
 * the pins, the secrets and variables. Before each Run its /health says whether it serves this clone, on the same
 * contract.
 */

const HEALTH_MS = 3_000;

export const localServerUrl = () =>
    (vscode.workspace.getConfiguration('flowtinus').get<string>('localServer') || 'http://localhost:5190').replace(/\/+$/, '');

/** the server's answer, or undefined when none answers */
export async function callLocalServer(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<Answer | undefined> {
    try {
        const response = await fetch(`${localServerUrl()}${path}`, {
            method,
            headers: { 'x-user-id': ADMIN.id, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
        });
        return { status: response.status, body: await response.json().catch(() => undefined) };
    } catch {
        return undefined;
    }
}

type Health = { environment?: string; contract?: number; workspaces?: string[]; branch?: string | null; commit?: string | null };

const gitOut = (root: string, args: string[]) => {
    const done = gitOutput(root, args);
    return done.ok ? done.out.trim() || null : null;
};

const sorted = (list: string[]) => [...list].sort().join('/');

/** why Run cannot go to the local server now, or null when it serves this clone on the same contract */
export async function runBlocked(tree: RepoTree): Promise<string | null> {
    const url = localServerUrl();
    const answer = await callLocalServer('GET', '/health', undefined, HEALTH_MS);
    if (!answer || answer.status !== 200 || !answer.body || typeof answer.body !== 'object') {
        return `The local server is not running (nothing answers at ${url}). Start it on this clone (docs/local-server/README.md), or set its address in the setting flowtinus.localServer.`;
    }
    const health = answer.body as Health;
    if (health.environment !== LOCAL_ENVIRONMENT) {
        return `The server at ${url} is not a local server (it reports ${health.environment ?? 'no environment'}). Run goes only to a local server on this clone.`;
    }
    // a local server from before the contract reports none: its image is behind
    const contract = health.contract ?? 0;
    if (contract < EXTENSION_CONTRACT_VERSION) {
        return `The local server speaks an older contract (${contract}) than this extension (${EXTENSION_CONTRACT_VERSION}). Rebuild the server's image (docker compose --profile server build in the Flowtinus repo), then restart the local server.`;
    }
    if (contract > EXTENSION_CONTRACT_VERSION) {
        return `This extension speaks an older contract (${EXTENSION_CONTRACT_VERSION}) than the local server (${contract}). Update it: bun run vscode:install in the Flowtinus repo.`;
    }
    const branch = gitOut(tree.root, ['symbolic-ref', '--short', '-q', 'HEAD']);
    const commit = gitOut(tree.root, ['rev-parse', '-q', '--verify', 'HEAD']);
    if (
        sorted(health.workspaces ?? []) !== sorted(tree.workspaces()) ||
        (health.branch ?? null) !== branch ||
        (health.commit ?? null) !== commit
    ) {
        return `The local server at ${url} is on another clone (it serves ${(health.workspaces ?? []).join(', ') || 'no workspace'} on ${health.branch ?? 'a detached HEAD'} at ${health.commit?.slice(0, 7) ?? 'no commit'}; this clone has ${tree.workspaces().join(', ') || 'no workspace'} on ${branch ?? 'a detached HEAD'} at ${commit?.slice(0, 7) ?? 'no commit'}).`;
    }
    return null;
}

const OF_THE_TREE = new Set(['flow', 'script', 'connection', 'project', 'workspace']);

/** saves the tree's dirty files (flows, scripts, connections, project.yaml, workspace.yaml), never another file */
export async function saveTree(tree: RepoTree): Promise<Answer | null> {
    const dirty = vscode.workspace.textDocuments.filter(document => {
        const path = document.isDirty && document.uri.scheme === 'file' ? tree.pathOf(document.uri.fsPath) : undefined;
        return path !== undefined && OF_THE_TREE.has(repoEntry(path).kind);
    });
    const failed: string[] = [];
    for (const document of dirty) {
        if (!(await document.save())) {
            failed.push(vscode.workspace.asRelativePath(document.uri));
        }
    }
    return failed.length ? refused(409, 'not-saved', `${failed.join(', ')} could not be saved, so the flow did not run.`) : null;
}

/** Start Run refused because the tree is not valid: shown with a way to Problems */
export function showRefusal(message: string): void {
    void vscode.window.showErrorMessage(message, 'Show Problems').then(choice => {
        if (choice) {
            void vscode.commands.executeCommand('workbench.actions.view.problems');
        }
    });
}
