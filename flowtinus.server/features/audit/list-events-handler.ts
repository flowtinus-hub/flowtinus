import { z } from 'zod';
import { requireServerAdmin } from '#features/users/server-admin';
import { existingPage } from '#shared/use-cases/existing-page';
import type { UseCaseContext } from '#shared/use-cases/use-case-context';
import type { UseCaseHandler } from '#shared/use-cases/use-case-handler';
import { success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { plainText, validate } from '#shared/use-cases/validate';
import { EVENT_RESULTS, IDENTITY, IDENTITY_ACTIONS, type EventResult, type IdentityAction } from './identity-events';

const PAGE_SIZE = 50;
const FIRST_INSTANT = Date.parse('0001-01-01T00:00:00Z');
const LAST_INSTANT = Date.parse('9999-12-31T23:59:59.999Z');

const Instant = z.iso
    .datetime({ offset: true, error: 'Use an ISO date and time' })
    .transform(text => Date.parse(text))
    .refine(ms => ms >= FIRST_INSTANT && ms <= LAST_INSTANT, 'Use a year from 1 to 9999')
    .transform(ms => new Date(ms).toISOString());

export const ListEventsQuery = z.object({
    from: Instant.optional(),
    /** not included */
    to: Instant.optional(),
    user: plainText().trim().max(320, 'Too long').default(''),
    action: z.enum(IDENTITY_ACTIONS, 'Unknown event').optional(),
    result: z.enum(EVENT_RESULTS, 'Use success or failure').optional(),
    page: z.coerce.number().int().min(1).default(1),
    /** the newest event the first page counted: the events recorded since would move the next pages */
    upTo: z
        .string()
        .regex(/^\d{1,18}$/, 'Invalid')
        .optional(),
});

type Person = { id: string; name: string; email: string };

export type EventView = {
    id: string;
    at: string;
    action: IdentityAction;
    category: typeof IDENTITY;
    result: EventResult;
    actor: ({ kind: 'user' } & Person) | { kind: 'command' | 'unknown' };
    target: ({ type: 'user' } & Person) | { type: 'token'; id: string; name: string } | null;
    workspace: { handle: string; name: string } | null;
    details: Record<string, string>;
    address: string | null;
    browser: string | null;
};

export type EventPage = { items: EventView[]; total: number; page: number; pageSize: number; upTo: string | null };

type Row = Pick<EventView, 'id' | 'action' | 'category' | 'result' | 'details' | 'address' | 'browser'> & {
    at: Date | string;
    actor_kind: 'user' | 'command' | 'unknown';
    actor_id: string;
    actor_name: string;
    actor_email: string;
    target_type: 'user' | 'token' | null;
    target_id: string;
    target_name: string;
    target_email: string;
    workspace_handle: string | null;
    workspace_name: string;
};

function targetOf(row: Row): EventView['target'] {
    if (row.target_type === 'user') {
        return { type: 'user', id: row.target_id, name: row.target_name, email: row.target_email };
    }
    return row.target_type ? { type: row.target_type, id: row.target_id, name: row.target_name } : null;
}

const toView = (row: Row): EventView => ({
    id: row.id,
    at: new Date(row.at).toISOString(),
    action: row.action,
    category: row.category,
    result: row.result,
    actor:
        row.actor_kind === 'user'
            ? { kind: 'user', id: row.actor_id, name: row.actor_name, email: row.actor_email }
            : { kind: row.actor_kind },
    target: targetOf(row),
    workspace: row.workspace_handle === null ? null : { handle: row.workspace_handle, name: row.workspace_name },
    details: row.details,
    address: row.address,
    browser: row.browser,
});

const MATCHES = `WITH people AS (
         SELECT id FROM users WHERE position(lower($3) IN lower(name)) > 0 OR position(lower($3) IN lower(email)) > 0
       ), matches AS (
         SELECT * FROM audit_events
          WHERE ($1::timestamptz IS NULL OR at >= $1) AND ($2::timestamptz IS NULL OR at < $2)
            AND ($3::text = '' OR actor_id IN (SELECT id FROM people)
                 OR (target_type = 'user' AND target_id IN (SELECT id FROM people)))
            AND ($4::text IS NULL OR action = $4) AND ($5::text IS NULL OR result = $5)
            AND ($6::bigint IS NULL OR id <= $6)
       )`;

export class ListEventsHandler implements UseCaseHandler<EventPage> {
    async handle(input: unknown, ctx: UseCaseContext): Promise<UseCaseResult<EventPage>> {
        const denied = await requireServerAdmin(ctx.db, ctx.userId, 'read the audit');
        if (denied) {
            return denied;
        }

        const parsed = validate(ListEventsQuery, input);
        if (!parsed.ok) {
            return parsed;
        }

        const { from, to, user, action, result } = parsed.value;
        const filters = [from ?? null, to ?? null, user, action ?? null, result ?? null];
        const [count] = await ctx.db.query<{ total: number; upTo: string | null }>(
            `${MATCHES} SELECT count(*)::int AS total, max(id)::text AS "upTo" FROM matches`,
            [...filters, parsed.value.upTo ?? null],
        );
        const { total, upTo } = count!;
        const page = existingPage(parsed.value.page, total, PAGE_SIZE);
        const rows = await ctx.db.query<Row>(
            `${MATCHES}
             SELECT e.id::text AS id, e.at, e.action, e.category, e.result, e.details, e.address, e.browser,
                    e.actor_kind, a.id AS actor_id, a.name AS actor_name, a.email AS actor_email,
                    e.target_type, e.target_id, coalesce(t.name, k.name) AS target_name, t.email AS target_email,
                    w.handle AS workspace_handle, w.name AS workspace_name
               FROM (SELECT * FROM matches ORDER BY at DESC, id DESC LIMIT ${PAGE_SIZE} OFFSET $7::int) e
               LEFT JOIN users a ON a.id = e.actor_id
               LEFT JOIN users t ON e.target_type = 'user' AND t.id = e.target_id
               LEFT JOIN api_tokens k ON e.target_type = 'token' AND k.id = e.target_id
               LEFT JOIN workspaces w ON w.id = e.workspace_id
              ORDER BY e.at DESC, e.id DESC`,
            [...filters, upTo, (page - 1) * PAGE_SIZE],
        );
        return success({ items: rows.map(toView), total, page, pageSize: PAGE_SIZE, upTo });
    }
}
