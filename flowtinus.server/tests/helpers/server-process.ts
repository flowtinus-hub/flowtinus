export async function freePort(): Promise<number> {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port!;
    await probe.stop(true);
    return port;
}

export async function upOrExited(server: { exitCode: number | null }, url: string): Promise<void> {
    const up = () =>
        fetch(`${url}/health`).then(
            r => r.ok,
            () => false,
        );
    while (server.exitCode === null && !(await up())) {
        await Bun.sleep(100);
    }
}
