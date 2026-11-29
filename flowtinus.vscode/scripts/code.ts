// `code` is a .cmd on Windows, which only a shell runs
export const codeCommand = (args: string[]): string[] =>
    process.platform === 'win32' ? ['cmd', '/c', 'code', ...args] : ['code', ...args];
