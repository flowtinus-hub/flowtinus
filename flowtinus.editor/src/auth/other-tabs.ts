import { closePage, currentSession, endSession, isOver, resumeSession, signedInAs } from './session';
import { hasUnsentEdits } from './unsent-edits';
import { browserUser, onBrowserUser } from './user-storage';

function followBrowserUser(id: string | null) {
    if (isOver()) {
        return;
    }
    const { status } = currentSession();
    if (id === null) {
        closePage('signed-out');
    } else if (id === signedInAs()) {
        if (status === 'ended') {
            resumeSession();
        }
    } else if (id) {
        closePage('another-user');
    } else if (status === 'active') {
        endSession();
    }
}

/** Back can restore a page as it was in memory, without the events it missed meanwhile */
function followAfterRestore() {
    const id = browserUser();
    if (currentSession().status === 'leaving' || (id === undefined && !hasUnsentEdits())) {
        window.location.reload();
    } else if (id !== undefined) {
        followBrowserUser(id);
    }
}

export function followOtherTabs() {
    onBrowserUser(followBrowserUser);
    window.addEventListener('pageshow', event => event.persisted && followAfterRestore());
}
