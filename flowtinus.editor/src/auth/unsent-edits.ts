/** what the page typed and the server does not have, a save it refused included */
type Source = () => boolean;

const sources = new Set<Source>();

export function watchUnsentEdits(source: Source): () => void {
    sources.add(source);
    return () => void sources.delete(source);
}

export const hasUnsentEdits = () => [...sources].some(source => source());

export async function waitForAutosaves(timeoutMs = 5_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (hasUnsentEdits() && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}
