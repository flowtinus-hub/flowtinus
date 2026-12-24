import type { RunProgress, RunRecord } from '@flowtinus/core';
import { currentSession, untilSignedIn } from '@/auth/session';
import { getRun, type RunUsage } from '@/data/flows/flows-api';
import { followRun } from '@/data/flows/run-events';
import type { ApiError } from '@/lib/api';
import { isOpen } from './run-history';

const REOPEN_MS = 500;

export type RunEnd = { record: RunRecord | null; usage: RunUsage | null } | { error: ApiError };

/** through a stream that closes, a server away and a session that ends and is signed in again; never resolves once aborted */
export async function followRunToEnd(
    id: string,
    onProgress: (progress: RunRecord | RunProgress) => void,
    signal: AbortSignal = new AbortController().signal,
): Promise<RunEnd> {
    for (;;) {
        await untilSignedIn();
        const end = await followRun(id, onProgress, signal);
        if (end) {
            return end;
        }

        if (signal.aborted) {
            return new Promise<never>(() => {});
        }

        const run = await getRun(id);
        if (run.ok) {
            const { status, record, usage } = run.value;
            if (!isOpen(status)) {
                return { record: record && record.status !== 'running' ? record : null, usage };
            }
            if (record) {
                onProgress(record);
            }
        } else if (currentSession().status === 'active' && run.error.code !== 'unavailable') {
            return { error: run.error };
        }
        await new Promise(resolve => setTimeout(resolve, REOPEN_MS));
    }
}
