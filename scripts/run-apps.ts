import { fileURLToPath } from 'node:url';
import { stopTree } from './stop-tree';

export type App = { name: string; cwd: string; cmd: string[]; color: string; env?: Record<string, string | undefined> };

/** Vite itself, not `bun run dev`: killed with its parent, that one leaves Vite running on its own */
export const EDITOR_CMD = ['node', 'node_modules/vite/bin/vite.js'];

const RESET = '\x1b[0m';

async function pipe(stream: ReadableStream<Uint8Array>, prefix: string, out: NodeJS.WriteStream) {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of stream) {
        const lines = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
            out.write(`${prefix}${line}\n`);
        }
    }

    if (pending) {
        out.write(`${prefix}${pending}\n`);
    }
}

/**
 * Runs the apps together, each line prefixed with its name. Ctrl+C (or any of them stopping) stops them all, process
 * trees included: on Windows, `bun run --filter` left them running. So does the end of this process when it is killed.
 */
export function runApps(apps: App[], cleanUp: () => Promise<void> = async () => {}): void {
    const children = apps.map(app => {
        const child = Bun.spawn(app.cmd, {
            cwd: app.cwd,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: { ...(app.env ?? process.env), FORCE_COLOR: '1' },
        });
        const prefix = `${app.color}[${app.name}]${RESET} `;
        void pipe(child.stdout, prefix, process.stdout);
        void pipe(child.stderr, prefix, process.stderr);
        return { app, child };
    });

    const guard = Bun.spawn(
        [
            'bun',
            '--no-env-file',
            fileURLToPath(new URL('./stop-after-parent.ts', import.meta.url)),
            ...children.map(({ child }) => String(child.pid)),
        ],
        { stdin: 'pipe', stdout: 'ignore', stderr: 'inherit' },
    );
    let stopping = false;

    async function stopAll(code: number) {
        if (stopping) {
            return;
        }

        stopping = true;
        guard.kill();
        for (const { child } of children) {
            if (child.exitCode === null) {
                stopTree(child.pid);
            }
        }

        await cleanUp().catch(error => console.error(error));
        process.exit(code);
    }

    process.on('SIGINT', () => stopAll(0));
    process.on('SIGTERM', () => stopAll(0));
    process.on('SIGBREAK', () => stopAll(0));

    for (const { app, child } of children) {
        void child.exited.then(code => {
            if (!stopping) {
                console.log(`${app.color}[${app.name}]${RESET} stopped (code ${code}); stopping the others too.`);
                void stopAll(code ?? 1);
            }
        });
    }
}
