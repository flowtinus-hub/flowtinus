type Person = { id: string; name: string; email: string };

export type EventResult = 'success' | 'failure';

export type IdentityEvent = {
    id: string;
    at: Date;
    action: string;
    category: 'identity';
    result: EventResult;
    actor: ({ kind: 'user' } & Person) | { kind: 'command' | 'unknown' };
    target: ({ type: 'user' } & Person) | { type: 'token'; id: string; name: string } | null;
    workspace: { handle: string; name: string } | null;
    details: Record<string, string>;
    address: string | null;
    browser: string | null;
};

export type EventPage = { items: IdentityEvent[]; total: number; page: number; pageSize: number; upTo: string | null };

export type EventFilter = {
    /** days, both included: yyyy-mm-dd */
    from: string;
    to: string;
    user: string;
    action: string;
    result: string;
    page: number;
    /** the newest event page 1 had; '' for page 1 itself */
    upTo: string;
};

export const ACTION_LABEL: Record<string, string> = {
    'sign-in': 'Sign-in',
    'sign-out': 'Sign-out',
    'token-created': 'Token created',
    'token-revoked': 'Token revoked',
    'workspace-role-changed': 'Workspace role changed',
    'sign-in-wait': 'Too many attempts',
    'setup-code-created': 'Setup code created',
    setup: 'Server set up',
};

const BROWSERS: [RegExp, string][] = [
    [/Edg\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Firefox\//, 'Firefox'],
    [/Chrome\//, 'Chrome'],
    [/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
    [/Windows/, 'Windows'],
    [/Android/, 'Android'],
    [/iPhone|iPad/, 'iOS'],
    [/Mac OS X/, 'macOS'],
    [/Linux/, 'Linux'],
];

const nameIn = (names: [RegExp, string][], text: string) => names.find(([pattern]) => pattern.test(text))?.[1];

export function browserName(userAgent: string): string {
    const browser = nameIn(BROWSERS, userAgent);
    const system = nameIn(SYSTEMS, userAgent);
    return browser ? `${browser}${system ? ` on ${system}` : ''}` : (userAgent.split(' ')[0] ?? userAgent);
}
