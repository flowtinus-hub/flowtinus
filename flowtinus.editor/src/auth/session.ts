import { useSyncExternalStore } from 'react';
import { signInPath } from '@/app/paths';
import { hasUnsentEdits } from './unsent-edits';
import { claimStorage, clearBrowserData, clearTabData, markSessionEnded } from './user-storage';

export type Session = { status: 'active' } | { status: 'ended' | 'another-user'; unsent: boolean } | { status: 'leaving' };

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

export const isOver = () => userId === null || session.status === 'leaving' || session.status === 'another-user';

export function sessionRefused(code: string) {
    if (isOver()) {
        return;
    }
    if (code === 'another-user') {
        yieldToAnotherUser();
    } else if (session.status === 'active') {
        endSession();
        markSessionEnded();
    }
}

export const endSession = () => moveTo({ status: 'ended', unsent: hasUnsentEdits() });

export const resumeSession = () => moveTo({ status: 'active' });

export function yieldToAnotherUser() {
    const unsent = hasUnsentEdits();
    moveTo({ status: 'another-user', unsent });
    if (!unsent) {
        leaveTo('/');
    }
}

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
