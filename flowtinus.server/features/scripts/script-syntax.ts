/** why the code does not compile (TypeScript syntax only, not types), or null */
export function syntaxError(code: string): string | null {
    try {
        new Bun.Transpiler({ loader: 'ts' }).transformSync(code);
        return null;
    } catch (e) {
        return e instanceof Error ? e.message : String(e);
    }
}
