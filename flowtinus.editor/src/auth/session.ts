import { useSyncExternalStore } from 'react';
import { signInPath } from '@/app/paths';
import { hasUnsentEdits } from './unsent-edits';
import { claimStorage, clearBrowserData, clearTabData, markSessionEnded } from './user-storage';

/** no way back to the page: what it holds is of a user who is gone */
type Over = 'signed-out' | 'another-user';

export type Session = { status: 'active' } | { status: 'ended' | Over; unsent: boolean } | { status: 'leaving' };

let userId: string | null = null;
let session: Session = { status: 'active' };
let streams = new AbortController();
const listeners = new Set<() => void>();

export const signedInAs = () => userId;
export const currentSession = () => session;
export const sessionSignal = () => streams.signal;

export function watchSession(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export function untilSignedIn(): Promise<void> {
    if (session.status === 'active') {
        return Promise.resolve();
    }
    return new Promise(resolve => {
        const stop = watchSession(() => {
            if (session.status === 'active') {
                stop();
                resolve();
            }
        });
    });
}

export const useSession = (): Session => useSyncExternalStore(watchSession, currentSession);

function moveTo(next: Session) {
    session = next;
    if (next.status === 'active') {
        streams = new AbortController();
    } else {
        streams.abort();
    }
    listeners.forEach(listener => listener());
}

export function beginSession(id: string) {
    userId = id;
    claimStorage(id);
}

export const isOver = () => userId === null || (session.status !== 'active' && session.status !== 'ended');

export function sessionRefused(code: string) {
    if (userId === null || isOver()) {
        return;
    }
    if (code === 'another-user') {
        closePage('another-user');
    } else if (session.status === 'active') {
        endSession();
        markSessionEnded(userId);
    }
}

export const endSession = () => moveTo({ status: 'ended', unsent: hasUnsentEdits() });

export const resumeSession = () => moveTo({ status: 'active' });

export function closePage(status: Over) {
    const unsent = hasUnsentEdits();
    moveTo({ status, unsent });
    clearTabData();
    if (!unsent) {
        leaveClosedPage();
    }
}

/** home sends whoever is not signed in to the sign-in */
export const leaveClosedPage = () => leaveTo('/');

export function leaveTo(path: string) {
    moveTo({ status: 'leaving' });
    clearTabData();
    // a full load: nothing in memory outlives the session
    window.location.replace(path);
}

export function leaveSignedOut() {
    clearBrowserData();
    leaveTo(signInPath());
}

export const leaveToSignIn = () => leaveTo(signInPath(`${window.location.pathname}${window.location.search}${window.location.hash}`));
