import { api } from '@/lib/api';
import { isPageHidden } from '@/lib/use-page-visible';

const CHECK_EVERY_MS = 4_000;
const RENEW_EVERY_MS = 60_000;
const INPUTS = ['pointerdown', 'keydown', 'wheel'] as const;

/** Even a page with no live data must notice a session ended elsewhere. */
export function checkWhileVisible(): () => void {
    let pending: AbortController | undefined;
    const check = () => {
        pending?.abort();
        if (!isPageHidden()) {
            pending = new AbortController();
            void api('/auth/sessions/current', { signal: pending.signal });
        }
    };
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
        pending?.abort();
        clearInterval(timer);
        document.removeEventListener('visibilitychange', check);
    };
}

/** the only thing that renews a session: every other request may be one the page makes by itself */
export function renewWhileUsed(): () => void {
    let renewedAt = 0;
    const used = (event: Event) => {
        if (event.isTrusted && Date.now() - renewedAt >= RENEW_EVERY_MS) {
            renewedAt = Date.now();
            void api('/auth/sessions/current/renew', { method: 'POST' });
        }
    };
    INPUTS.forEach(input => window.addEventListener(input, used, { capture: true, passive: true }));
    return () => INPUTS.forEach(input => window.removeEventListener(input, used, { capture: true }));
}
