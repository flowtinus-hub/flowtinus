import { reconcileFromDisk } from '#features/git/disk-reconcile';
import { readDiskText, writeDisk } from '#features/git/disk-write';
import type { UseCaseContext } from '#shared/use-cases/use-case-context';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { saveBlob, scriptBlobs, scriptRepoPath } from './script-store';

/*
 * A script on a local server: its revision is the hash of its file's text as read (the text kept by that hash), so a
 * save merges three ways on the text the page or the agent read, whatever the disk poller reconciled since.
 */

/** the file's text (the reconciled one while the file is not there) and its hash */
export async function readDiskScript(
    ctx: UseCaseContext,
    root: string,
    projectId: string,
    script: { path: string; content: string },
): Promise<{ content: string; revision: string }> {
    const content = readDiskText(root, await scriptRepoPath(ctx.db, ctx.workspaceId, projectId, script.path)) ?? script.content;
    return { content, revision: await saveBlob(ctx.db, ctx.workspaceId, content) };
}

export const scriptChangedOnDisk = () =>
    fail(
        'conflict',
        'This script changed on disk since it was opened, and the change cannot be merged with yours: nothing was written. Reload it to see the latest version.',
    );

/** answers the hash of the text saved, not of a merged one: what the disk has then differs, and is read again */
export async function saveDiskScript(
    ctx: UseCaseContext,
    root: string,
    projectId: string,
    path: string,
    content: string,
    hash: string | null,
): Promise<UseCaseResult<{ revision: string }>> {
    const opened = hash === null ? undefined : (await scriptBlobs(ctx.db, ctx.workspaceId, [hash])).get(hash);
    if (opened === undefined) {
        return scriptChangedOnDisk();
    }
    const written = await writeDisk(root, [
        { path: await scriptRepoPath(ctx.db, ctx.workspaceId, projectId, path), text: content, base: opened },
    ]);
    if (!written.ok) {
        return scriptChangedOnDisk();
    }
    const saved = await saveBlob(ctx.db, ctx.workspaceId, content);
    await reconcileFromDisk(ctx);
    return success({ revision: saved });
}
