import { api } from '@/lib/api';

const RENEW_EVERY_MS = 60_000;
const INPUTS = ['pointerdown', 'keydown', 'wheel'] as const;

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
