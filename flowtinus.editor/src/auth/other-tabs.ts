import { currentSession, endSession, isOver, leaveToSignIn, resumeSession, signedInAs, yieldToAnotherUser } from './session';
import { hasUnsentEdits } from './unsent-edits';
import { browserUser, onBrowserUser } from './user-storage';

function followBrowserUser(id: string | null) {
    if (isOver()) {
        return;
    }
    const { status } = currentSession();
    if (id === signedInAs()) {
        if (status === 'ended') {
            resumeSession();
        }
    } else if (id) {
        yieldToAnotherUser();
    } else if (status === 'active') {
        const signedOut = id === null;
        if (signedOut && !hasUnsentEdits()) {
            leaveToSignIn();
        } else {
            endSession();
        }
    }
}

export function followOtherTabs() {
    onBrowserUser(followBrowserUser);
    // Back can restore a page as it was in memory, the previous user's included
    window.addEventListener('pageshow', event => {
        if (event.persisted && signedInAs() !== null && browserUser() !== signedInAs()) {
            window.location.reload();
        }
    });
}
