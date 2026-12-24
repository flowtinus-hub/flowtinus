/** what the page typed and the server does not have, a save it refused included */
type Source = () => boolean;

type SaveMode = 'autosave' | 'manual';
const sources = new Map<Source, SaveMode>();

export function watchUnsentEdits(source: Source, mode: SaveMode = 'autosave'): () => void {
    sources.set(source, mode);
    return () => void sources.delete(source);
}

export const hasUnsentEdits = () => [...sources.keys()].some(source => source());

export async function waitForAutosaves(timeoutMs = 5_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until && [...sources].some(([source, mode]) => mode === 'autosave' && source())) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}
