import { z } from 'zod';
import { recordIdentityEvent, type IdentityAction } from '#features/audit/identity-events';
import type { Database } from '#shared/database/database';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { plainText, validate } from '#shared/use-cases/validate';
import { refuseLastServerAdmin, workspacesOnlyAdminOf, type OrphanedWorkspace } from './last-admin';
import { asServerAdmin, onUser, requireServerAdmin, type AdminRequest, type ManagedUser } from './server-admin';
import { USER_STATUSES, UserEmail, type UserStatus } from './user';
import { changeStatus, refuseUnless } from './user-life';
import { makeLink, type NewLink } from './user-links';
import { userName } from './user-name';

const WHAT = 'manage users';
const PAGE_SIZE = 50;

export const ListUsersQuery = z.object({
    /** part of the name or of the current email */
    search: plainText().trim().max(320, 'Too long').default(''),
    status: z.enum(USER_STATUSES, 'Use invited, active or deactivated').optional(),
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
});

export type UserView = {
    id: string;
    name: string;
    email: string;
    handle: string;
    status: UserStatus;
    isAdmin: boolean;
    /** false: they never signed in, and come back as invited */
    everActive: boolean;
    /** of an invited user's link; null when there is none */
    invitationExpiresAt: string | null;
};

export type UserPage = { items: UserView[]; total: number; page: number; pageSize: number };

export async function listUsers({ db, userId }: AdminRequest, input: unknown): Promise<UseCaseResult<UserPage>> {
    const denied = await requireServerAdmin(db, userId, WHAT);
    if (denied) {
        return denied;
    }
    const parsed = validate(ListUsersQuery, input);
    if (!parsed.ok) {
        return parsed;
    }

    const { search, status } = parsed.value;
    const matches = `FROM users u
         WHERE ($1::text = '' OR position(lower($1) IN lower(u.name)) > 0 OR position(lower($1) IN lower(u.email)) > 0)
           AND ($2::text IS NULL OR u.status = $2)`;
    const filters = [search, status ?? null];
    const [count] = await db.query<{ total: number }>(`SELECT count(*)::int AS total ${matches}`, filters);
    const { total } = count!;
    const page = Math.min(parsed.value.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
    const rows = await db.query<Omit<UserView, 'invitationExpiresAt'> & { expires: Date | null }>(
        `SELECT u.id, u.name, u.email, u.handle, u.status, u.is_admin AS "isAdmin", u.activated_at IS NOT NULL AS "everActive",
                (SELECT l.expires_at FROM user_links l WHERE l.user_id = u.id AND l.kind = 'invitation') AS expires
           ${matches} ORDER BY lower(u.name), u.id LIMIT ${PAGE_SIZE} OFFSET $3::int`,
        [...filters, (page - 1) * PAGE_SIZE],
    );
    const items = rows.map(({ expires, ...user }) => ({
        ...user,
        invitationExpiresAt: expires && new Date(expires).toISOString(),
    }));
    return success({ items, total, page, pageSize: PAGE_SIZE });
}

const recordOn = (tx: Database, admin: AdminRequest, action: IdentityAction, id: string, details?: Record<string, string>) =>
    recordIdentityEvent(tx, {
        action,
        actor: { userId: admin.userId },
        target: { type: 'user', id },
        details,
        client: admin.client,
        at: admin.now,
    });

async function refuseTakenEmail(tx: Database, email: string, except?: string): Promise<UseCaseResult<never> | null> {
    const taken = await tx.query('SELECT 1 FROM user_emails WHERE lower(email) = lower($1) AND user_id IS DISTINCT FROM $2::uuid', [
        email,
        except ?? null,
    ]);
    return taken.length > 0 ? fail('conflict', 'This email is, or was, of another user.', { email: 'Already in use' }) : null;
}

export const InviteCommand = z.object({ name: userName(), email: UserEmail });

export async function inviteUser(admin: AdminRequest, input: unknown): Promise<UseCaseResult<{ id: string; link: NewLink }>> {
    return asServerAdmin<{ id: string; link: NewLink }>(admin, WHAT, async tx => {
        const parsed = validate(InviteCommand, input);
        if (!parsed.ok) {
            return parsed;
        }
        const { name, email } = parsed.value;
        const taken = await refuseTakenEmail(tx, email);
        if (taken) {
            return taken;
        }
        const id = crypto.randomUUID();
        await tx.query("INSERT INTO users (id, name, email, status, activated_at) VALUES ($1, $2, $3, 'invited', NULL)", [id, name, email]);
        await recordOn(tx, admin, 'invitation-created', id);
        return success({ id, link: await makeLink(tx, id, 'invitation', admin.now) });
    });
}

export const resendInvitation = (admin: AdminRequest, id: string): Promise<UseCaseResult<{ link: NewLink }>> =>
    onUser<{ link: NewLink }>(admin, id, WHAT, async (tx, user) => {
        const refused = refuseUnless(user, 'invited');
        if (refused) {
            return refused;
        }
        await recordOn(tx, admin, 'invitation-resent', id);
        return success({ link: await makeLink(tx, id, 'invitation', admin.now) });
    });

export const makeRecoveryLink = (admin: AdminRequest, id: string): Promise<UseCaseResult<{ link: NewLink }>> =>
    onUser<{ link: NewLink }>(admin, id, WHAT, async (tx, user) => {
        const refused = refuseUnless(user, 'active');
        if (refused) {
            return refused;
        }
        await recordOn(tx, admin, 'recovery-created', id);
        return success({ link: await makeLink(tx, id, 'recovery', admin.now) });
    });

export const ChangeEmailCommand = z.object({ email: UserEmail });

/** of an invited user, a correction: it leaves no trace of the wrong email, and the link sent to it is void */
export const changeEmail = (admin: AdminRequest, id: string, input: unknown): Promise<UseCaseResult<{ link: NewLink | null }>> =>
    onUser<{ link: NewLink | null }>(admin, id, WHAT, async (tx, user) => {
        const parsed = validate(ChangeEmailCommand, input);
        if (!parsed.ok) {
            return parsed;
        }
        const { email } = parsed.value;
        const refused = refuseUnless(user, 'invited', 'active') ?? (await refuseTakenEmail(tx, email, id));
        if (refused) {
            return refused;
        }
        if (email === user.email) {
            return fail('validation', 'This is already their email.', { email: 'Already their email' });
        }
        if (user.status === 'invited') {
            await tx.query('UPDATE users SET email = $2, handle = NULL WHERE id = $1', [id, email]);
            await recordOn(tx, admin, 'invitation-corrected', id);
            return success({ link: await makeLink(tx, id, 'invitation', admin.now) });
        }
        await tx.query('UPDATE users SET email = $2 WHERE id = $1', [id, email]);
        await recordOn(tx, admin, 'email-changed', id, { from: user.email, to: email });
        return success({ link: null });
    });

export const cancelInvitation = (admin: AdminRequest, id: string) =>
    onUser(admin, id, WHAT, (tx, user) => changeStatus(tx, user, 'cancel', admin.userId, admin));

export const reactivateUser = (admin: AdminRequest, id: string) =>
    onUser(admin, id, WHAT, (tx, user) => changeStatus(tx, user, 'reactivate', admin.userId, admin));

type Orphaned = { withoutAdmin: OrphanedWorkspace[] };

export const deactivateUser = (admin: AdminRequest, id: string): Promise<UseCaseResult<Orphaned>> =>
    onUser<Orphaned>(admin, id, WHAT, async (tx, user) => {
        const withoutAdmin = await workspacesOnlyAdminOf(tx, id);
        const changed = await changeStatus(tx, user, 'deactivate', admin.userId, admin);
        return changed.ok ? success({ withoutAdmin }) : changed;
    });

/** what deactivating them would leave without an active admin */
export async function previewDeactivation({ db, userId }: AdminRequest, id: string): Promise<UseCaseResult<Orphaned>> {
    return (await requireServerAdmin(db, userId, WHAT)) ?? success({ withoutAdmin: await workspacesOnlyAdminOf(db, id) });
}

export const ServerAdminCommand = z.object({ isAdmin: z.boolean('Use true or false') });

export const setServerAdmin = (admin: AdminRequest, id: string, input: unknown): Promise<UseCaseResult<{ isAdmin: boolean }>> =>
    onUser<{ isAdmin: boolean }>(admin, id, WHAT, async (tx: Database, user: ManagedUser) => {
        const parsed = validate(ServerAdminCommand, input);
        if (!parsed.ok) {
            return parsed;
        }
        const { isAdmin } = parsed.value;
        const refused = refuseUnless(user, 'active') ?? (isAdmin ? null : await refuseLastServerAdmin(tx, id));
        if (refused) {
            return refused;
        }
        if (isAdmin !== user.isAdmin) {
            await tx.query('UPDATE users SET is_admin = $2 WHERE id = $1', [id, isAdmin]);
            await recordOn(tx, admin, isAdmin ? 'server-admin-given' : 'server-admin-taken', id);
        }
        return success({ isAdmin });
    });
