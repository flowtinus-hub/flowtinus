import type { Database } from '#shared/database/database';
import { pgJson } from '#shared/database/jsonb';
import type { RequestClient } from '#shared/use-cases/use-case-context';

export const IDENTITY_ACTIONS = [
    'sign-in',
    'sign-out',
    'session-ended',
    'password-changed',
    'token-created',
    'token-revoked',
    'workspace-role-changed',
    'sign-in-wait',
    'setup-code-created',
    'setup',
    'invitation-created',
    'invitation-resent',
    'invitation-corrected',
    'invitation-cancelled',
    'invitation-accepted',
    'recovery-created',
    'recovery-used',
    'email-changed',
    'user-deactivated',
    'user-reactivated',
    'server-admin-given',
    'server-admin-taken',
    'workspace-entered',
    'identity-linked',
    'identity-unlinked',
    'user-provisioned',
    'emergency-recovery-created',
    'emergency-recovery-used',
] as const;

export type IdentityAction = (typeof IDENTITY_ACTIONS)[number];

export const IDENTITY = 'identity';

export const EVENT_RESULTS = ['success', 'failure'] as const;

export type EventResult = (typeof EVENT_RESULTS)[number];

export type IdentityEvent = {
    action: IdentityAction;
    /** `command`: whoever ran one on the server itself; `unknown`: nobody proved who they are */
    actor: { userId: string } | 'command' | 'unknown';
    target?: { type: 'user' | 'token'; id: string };
    result?: EventResult;
    workspaceId?: string;
    /** every server admin reads it: never a password, cookie, token, code or link, nor text typed where one could be */
    details?: Record<string, string>;
    client?: RequestClient;
    at?: Date;
};

/** With the transaction of the change it records as `db`, neither is kept without the other. */
export async function recordIdentityEvent(db: Database, event: IdentityEvent): Promise<void> {
    const { action, actor, target, result = 'success', workspaceId, details = {}, client, at } = event;
    const [kind, actorId] = typeof actor === 'string' ? [actor, null] : ['user', actor.userId];
    await db.query(
        `INSERT INTO audit_events (at, category, action, result, actor_kind, actor_id, target_type, target_id, workspace_id, details, address, browser)
         VALUES (coalesce($1::timestamptz, now()), $2, $3, $4, $5, $6, $7, $8, $9, $10::text::jsonb, $11, $12)`,
        [
            at ?? null,
            IDENTITY,
            action,
            result,
            kind,
            actorId,
            target?.type ?? null,
            target?.id ?? null,
            workspaceId ?? null,
            pgJson(details),
            client?.address ?? null,
            client?.browser ?? null,
        ],
    );
}
