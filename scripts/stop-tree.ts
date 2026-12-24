export function stopTree(pid: number): void {
    if (process.platform === 'win32') {
        Bun.spawnSync(['taskkill', '/pid', String(pid), '/T', '/F'], { stdout: 'ignore', stderr: 'ignore' });
        return;
    }

    try {
        process.kill(pid, 'SIGTERM');
    } catch {
        // it has ended already
    }
}
