/** `purpose` null: it came back too late to say what it was for */
export type ProviderReturn = { purpose: 'link' | 'reauthentication' | null; refused: string | null };

/** a channel and not the window's opener: many providers cut the two windows apart */
const CHANNEL = 'flowtinus.providerReturn';

export function announceReturn(returned: ProviderReturn) {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(returned);
    channel.close();
}

export function onProviderReturn(listener: (returned: ProviderReturn) => void): () => void {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<ProviderReturn>) => listener(event.data);
    return () => channel.close();
}
