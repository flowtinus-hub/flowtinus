const SCRIPTS_CHANGED_OUTSIDE = 'flowtinus:scripts-changed-outside';
const POLL_DISK_MS = 2_000;

export const announceScriptsChangedOutside = () => window.dispatchEvent(new Event(SCRIPTS_CHANGED_OUTSIDE));

export function onScriptsChangedOutside(listener: () => void): () => void {
    window.addEventListener(SCRIPTS_CHANGED_OUTSIDE, listener);
    return () => window.removeEventListener(SCRIPTS_CHANGED_OUTSIDE, listener);
}

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** a call while one runs starts one more after it, never beside it: an older answer is never written last */
export function oneAtATime(run: () => Promise<unknown>): () => Promise<void> {
    let running: Promise<void> | null = null;
    let again = false;
    const start = (): Promise<void> => {
        if (running) {
            again = true;
            return running;
        }
        running = run()
            .then(() => undefined)
            .finally(() => {
                running = null;
                if (again) {
                    again = false;
                    void start();
                }
            });
        return running;
    };
    return start;
}

const announceIfVisible = () => document.visibilityState === 'visible' && announceScriptsChangedOutside();
let watchers = 0;
let pollers = 0;
let poll: ReturnType<typeof setInterval> | undefined;

export function watchScriptsOutside(local: boolean): () => void {
    if (watchers++ === 0) {
        window.addEventListener('focus', announceScriptsChangedOutside);
        document.addEventListener('visibilitychange', announceIfVisible);
    }
    if (local && pollers++ === 0) {
        poll = setInterval(() => !document.hidden && announceScriptsChangedOutside(), POLL_DISK_MS);
    }
    return () => {
        if (--watchers === 0) {
            window.removeEventListener('focus', announceScriptsChangedOutside);
            document.removeEventListener('visibilitychange', announceIfVisible);
        }
        if (local && --pollers === 0) {
            clearInterval(poll);
        }
    };
}
