import type { Context } from 'hono';
import type { SSEStreamingApi } from 'hono/streaming';
import { membershipsOf, type Membership } from '#features/workspaces/memberships';
import type { AppEnv } from './app-env';

export const STREAM_CHECK_MS = 2_000;

/**
 * Resolves when access is over, at most two waits after it was: a check that fails or has no answer in half a wait is
 * asked once more, and then counts as a no.
 */
export async function untilAccessEnds(stream: SSEStreamingApi, everyMs: number, hasAccess: () => Promise<boolean>): Promise<void> {
    const ask = () => hasAccess().catch(() => new Promise<never>(() => {}));
    const firstOf = (asked: Promise<boolean>[]) => Promise.race([...asked, stream.sleep(everyMs / 2).then(() => null)]);
    let wait = everyMs;
    for (;;) {
        await stream.sleep(wait);
        if (stream.aborted || stream.closed) {
            return;
        }
        const askedAt = performance.now();
        const first = ask();
        const allowed = (await firstOf([first])) ?? (await firstOf([first, ask()]));
        if (!allowed) {
            return;
        }
        // counted from the question: a slow yes is already old when it comes
        wait = Math.max(0, askedAt + everyMs - performance.now());
    }
}

const rolesIn = (memberships: Membership[]) =>
    memberships
        .map(m => `${m.workspaceId} ${m.role}`)
        .sort()
        .join();

export const sameMemberships = (c: Context<AppEnv>, before: Membership[]) => async () => {
    const { db, userId } = c.get('useCase');
    return (await c.get('stillSignedIn')()) && rolesIn(await membershipsOf(db, userId)) === rolesIn(before);
};

/** of an archived workspace too: its runs can still be read */
export const stillMember = (c: Context<AppEnv>) => async () => {
    const { db, userId, workspaceId } = c.get('useCase');
    return (
        (await c.get('stillSignedIn')()) &&
        (await membershipsOf(db, userId, { withArchived: true })).some(m => m.workspaceId === workspaceId)
    );
};
