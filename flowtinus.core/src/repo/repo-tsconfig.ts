import { SCRIPT_GLOBALS } from '../components/script-globals';
import { handleOf } from '../names/handle';
import { scriptImportPrefix } from '../scripts/script-path';
import { repoEntry } from './repo-layout';

export const REPO_TSCONFIG = { config: 'tsconfig.json', globals: '.flowtinus/globals.d.ts' } as const;

/** the files that let tsc (and VS Code) check a repository's scripts as the editor does: its import paths and its globals */
export function repoTsconfig(files: Record<string, string>): Record<string, string> {
    const entries = Object.keys(files).map(repoEntry);
    const workspaces = entries.flatMap(entry => (entry.kind === 'workspace' ? [entry.workspace] : [])).sort();
    const projects = new Map<string, [string, string]>();
    for (const entry of entries) {
        if ('project' in entry && workspaces.includes(entry.workspace)) {
            projects.set(`${entry.workspace}/${entry.project}`, [entry.workspace, entry.project]);
        }
    }
    const paths = Object.fromEntries(
        [...projects.values()]
            .map(([workspace, project]) => [
                `${scriptImportPrefix(workspace, handleOf(project))}*`,
                [`./${workspace}/projects/${project}/scripts/*`],
            ])
            .sort(([a], [b]) => (a! < b! ? -1 : 1)),
    );
    const config = {
        compilerOptions: {
            target: 'ESNext',
            // the language only, as in the editor: what the runner gives a script comes with its globals, never the DOM
            lib: ['ESNext'],
            types: [],
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: false,
            noEmit: true,
            paths,
        },
        include: [...workspaces.map(workspace => `${workspace}/projects/*/scripts/**/*.ts`), REPO_TSCONFIG.globals],
    };
    return { [REPO_TSCONFIG.config]: `${JSON.stringify(config, null, 2)}\n`, [REPO_TSCONFIG.globals]: SCRIPT_GLOBALS };
}
