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
    'session-ended': 'Session ended',
    'password-changed': 'Password changed',
    'token-created': 'Token created',
    'token-revoked': 'Token revoked',
    'workspace-role-changed': 'Workspace role changed',
    'sign-in-wait': 'Too many attempts',
    'setup-code-created': 'Setup code created',
    setup: 'Server set up',
    'invitation-created': 'Invitation made',
    'invitation-resent': 'Invitation made again',
    'invitation-corrected': 'Invitation corrected',
    'invitation-cancelled': 'Invitation cancelled',
    'invitation-accepted': 'Invitation accepted',
    'recovery-created': 'Access recovery made',
    'recovery-used': 'Access recovery used',
    'email-changed': 'Email changed',
    'user-deactivated': 'User deactivated',
    'user-reactivated': 'User reactivated',
    'server-admin-given': 'Server admin given',
    'server-admin-taken': 'Server admin taken',
    'workspace-entered': 'Server admin entered a workspace',
    'identity-linked': 'Identity linked',
    'identity-unlinked': 'Identity unlinked',
    'user-provisioned': 'User made by a provider',
    'emergency-recovery-created': 'Emergency recovery made',
    'emergency-recovery-used': 'Emergency recovery used',
};
