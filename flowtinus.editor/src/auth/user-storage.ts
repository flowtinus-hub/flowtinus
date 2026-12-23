/** the browser's user, for its other tabs: the cookie they share is out of a script's reach */
const BROWSER_USER_KEY = 'flowtinus.signedInAs';
const TAB_USER_KEY = 'flowtinus.tabUser';
const USER_DATA = /^flowtinus\.(lastWorkspace|knownVariables|inputSamples)/;

function withStorage<T>(use: () => T): T | undefined {
    try {
        return use();
    } catch {
        // storage blocked: the server still refuses what a page sends as another user
        return undefined;
    }
}

function clearUserData(storage: Storage) {
    Object.keys(storage)
        .filter(key => USER_DATA.test(key))
        .forEach(key => storage.removeItem(key));
}

function claim(storage: Storage, key: string, id: string) {
    if (storage.getItem(key) !== id) {
        clearUserData(storage);
        storage.setItem(key, id);
    }
}

export function claimStorage(id: string) {
    withStorage(() => claim(localStorage, BROWSER_USER_KEY, id));
    withStorage(() => claim(sessionStorage, TAB_USER_KEY, id));
}

export const clearTabData = () => withStorage(() => clearUserData(sessionStorage));

export const clearBrowserData = () =>
    withStorage(() => {
        clearUserData(localStorage);
        localStorage.removeItem(BROWSER_USER_KEY);
    });

const ENDED = '';

/** a session that ended by itself, which is not a sign-out: one marked meanwhile by another tab stays */
export const markSessionEnded = (id: string) =>
    withStorage(() => {
        if (localStorage.getItem(BROWSER_USER_KEY) === id) {
            localStorage.setItem(BROWSER_USER_KEY, ENDED);
        }
    });

/** null: signed out; undefined: the storage is blocked, so nobody knows */
export const browserUser = () => withStorage(() => localStorage.getItem(BROWSER_USER_KEY));

export function onBrowserUser(listener: (id: string | null) => void) {
    window.addEventListener('storage', event => {
        // a null key: the whole storage was cleared, which is no sign-out either
        if (event.key === BROWSER_USER_KEY || event.key === null) {
            listener(event.key === null ? ENDED : event.newValue);
        }
    });
}
