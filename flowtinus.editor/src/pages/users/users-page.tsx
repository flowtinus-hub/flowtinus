import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { Ellipsis, UserPlus, Users } from 'lucide-react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { Filter, FILTER_SELECT, NoMatch } from '@/components/filter-toolbar';
import { Pages } from '@/components/pages';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { UserStatusBadge } from '@/components/user-status-badge';
import { useResource } from '@/data/use-resource';
import { STATUS_LABEL, type NewLink, type ServerUser, type UserFilter } from '@/data/users/user';
import { cancelInvitation, changeEmail, deactivateUser, inviteUser, listUsers, makeRecoveryLink, previewDeactivation, reactivateUser, resendInvitation, setServerAdmin, type LinkKind } from '@/data/users/users-api';
import { useMe } from '@/data/workspaces/use-workspace';
import { useDelayedSearch } from '@/hooks/use-delayed-search';
import type { ApiResult } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useLocalServer } from '@/lib/server-connection';
import { LinkDialog, PersonDialog, type PersonForm, type ShownLink } from './user-dialogs';

function filterOf(params: URLSearchParams): UserFilter {
    const status = params.get('status') ?? '';
    const page = Number(params.get('page'));
    return {
        search: params.get('search') ?? '',
        status: Object.hasOwn(STATUS_LABEL, status) ? status : '',
        page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    };
}

export function UsersPage() {
    const local = useLocalServer();
    const { state: meState, reload: reloadMe } = useMe();
    const [params, setParams] = useSearchParams();
    const filter = filterOf(params);
    const users = useResource(JSON.stringify(filter), () => listUsers(filter));
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const [form, setForm] = useState<PersonForm | null>(null);
    const [shown, setShown] = useState<ShownLink | null>(null);
    const [failure, setFailure] = useState('');
    const setFilters = (changes: Record<string, string>) =>
        setParams(
            current => {
                const next = new URLSearchParams(current);
                next.delete('page');
                Object.entries(changes).forEach(([key, value]) => (value ? next.set(key, value) : next.delete(key)));
                return next;
            },
            { replace: !('page' in changes) },
        );
    const [search, setSearch] = useDelayedSearch(filter.search, text => setFilters({ search: text }));

    if (local) {
        return <Navigate to="/" replace />;
    }

    const myId = meState.status === 'ready' ? meState.me.id : '';

    const showing = async <T extends { link: NewLink | null }>(kind: LinkKind, name: string, change: Promise<ApiResult<T>>) => {
        const result = await users.run(change);
        if (result.ok && result.value.link) {
            setShown({ kind, name, link: result.value.link });
        }
        return result;
    };

    const changing = async <T,>(user: ServerUser, change: Promise<ApiResult<T>>) => {
        const result = await users.run(change);
        if (result.ok && user.id === myId) {
            await reloadMe();
        }
        return result;
    };

    const invite = () =>
        setForm({
            title: 'Invite a user',
            description: 'You get a link to send them. Until they use it, they may already be added to workspaces.',
            submit: 'Invite',
            busy: 'Inviting...',
            onSubmit: person => showing('invitation', person.name.trim(), inviteUser(person)),
        });

    const actions: UserActions = {
        resend: user =>
            setConfirm({
                title: `Make a new invitation link for ${user.name}?`,
                description: 'The link made before stops working.',
                confirmLabel: 'Make the link',
                busyLabel: 'Making...',
                onConfirm: () => showing('invitation', user.name, resendInvitation(user.id)),
            }),
        email: user =>
            setForm({
                title: user.status === 'invited' ? 'Correct the email' : 'Change the email',
                description:
                    user.status === 'invited'
                        ? 'The invitation link made before stops working, and you get a new one to send.'
                        : `${user.name} signs in with the new one from now on. The earlier one stays theirs: nobody else can have it, and git commits made with it are still theirs.`,
                submit: 'Save',
                busy: 'Saving...',
                user,
                onSubmit: ({ email }) => changing(user, showing('invitation', user.name, changeEmail(user.id, email))),
            }),
        cancel: user =>
            setConfirm({
                title: `Cancel the invitation of ${user.name}?`,
                description: 'The link stops working and the user is deactivated. You can reactivate them and invite them again.',
                confirmLabel: 'Cancel the invitation',
                busyLabel: 'Cancelling...',
                destructive: true,
                onConfirm: () => users.run(cancelInvitation(user.id)),
            }),
        recover: user =>
            setConfirm({
                title: `Make an access recovery link for ${user.name}?`,
                description:
                    'With it they choose a new password, and every session they have ends. It works for 1 hour, and one made before stops working.',
                confirmLabel: 'Make the link',
                busyLabel: 'Making...',
                onConfirm: () => showing('recovery', user.name, makeRecoveryLink(user.id)),
            }),
        privilege: user =>
            setConfirm({
                title: user.isAdmin ? `Take the server admin privilege from ${user.name}?` : `Make ${user.name} a server admin?`,
                description: user.isAdmin
                    ? 'They no longer manage users or create workspaces. Their places in workspaces stay.'
                    : 'They manage the users of this server, create workspaces and read the audit. It gives no access to the content of a workspace.',
                confirmLabel: user.isAdmin ? 'Take it' : 'Make server admin',
                busyLabel: 'Saving...',
                destructive: user.isAdmin,
                onConfirm: () => changing(user, setServerAdmin(user.id, !user.isAdmin)),
            }),
        deactivate: async user => {
            setFailure('');
            const preview = await previewDeactivation(user.id);
            if (!preview.ok) {
                setFailure(preview.error.message);
                return;
            }
            const { withoutAdmin } = preview.value;
            setConfirm({
                title: `Deactivate ${user.name}?`,
                description:
                    'They lose access now: their sessions, access tokens and links end for good, and so does the server admin privilege. What they set up (schedules, webhooks, deployments) goes on.',
                warning: withoutAdmin.length > 0 && (
                    <>
                        Left without an active admin: {withoutAdmin.map(w => w.name).join(', ')}. A server admin can enter them from All
                        workspaces.
                    </>
                ),
                confirmLabel: 'Deactivate',
                busyLabel: 'Deactivating...',
                destructive: true,
                onConfirm: () => changing(user, deactivateUser(user.id)),
            });
        },
        reactivate: user =>
            setConfirm({
                title: `Reactivate ${user.name}?`,
                description: user.everActive
                    ? 'They sign in again with the password they had, and are back in their workspaces. No session, access token or server admin privilege comes back.'
                    : 'They never signed in, so they are invited again: make them a new invitation link after this.',
                confirmLabel: 'Reactivate',
                busyLabel: 'Reactivating...',
                onConfirm: () => users.run(reactivateUser(user.id)),
            }),
    };

    return (
        <div className="mx-auto flex w-full max-w-screen-2xl flex-1 flex-col gap-6">
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="grid gap-1.5">
                    <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
                    <p className="text-sm text-muted-foreground">Who may enter this server.</p>
                </div>
                <Button onClick={invite}>
                    <UserPlus /> Invite a user
                </Button>
            </header>

            <div className="flex flex-wrap items-end gap-3">
                <Filter id="search" label="User">
                    <Input
                        id="search"
                        className="w-60"
                        placeholder="Name or email"
                        value={search}
                        onChange={event => setSearch(event.target.value)}
                    />
                </Filter>
                <Filter id="status" label="State">
                    <select
                        id="status"
                        className={FILTER_SELECT}
                        value={filter.status}
                        onChange={event => setFilters({ status: event.target.value })}
                    >
                        <option value="">Any state</option>
                        {Object.entries(STATUS_LABEL).map(([status, label]) => (
                            <option key={status} value={status}>
                                {label}
                            </option>
                        ))}
                    </select>
                </Filter>
            </div>
            {failure && (
                <p className="text-sm text-destructive" role="alert">
                    {failure}
                </p>
            )}

            <ResourceView
                state={users.state}
                onRetry={() => void users.reload()}
                empty={{ icon: Users, text: 'No users.' }}
                isEmpty={() => false}
            >
                {value =>
                    value.items.length === 0 ? (
                        <NoMatch text="No user fits these filters." onClear={() => setParams({}, { replace: true })} />
                    ) : (
                        <>
                            <UserList users={value.items} myId={myId} actions={actions} />
                            <Pages
                                value={value}
                                back="Previous"
                                forward="Next"
                                onPage={page => setFilters({ page: page > 1 ? String(page) : '' })}
                            />
                        </>
                    )
                }
            </ResourceView>

            <PersonDialog form={form} onClose={() => setForm(null)} />
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
            <LinkDialog shown={shown} onClose={() => setShown(null)} />
        </div>
    );
}

type UserActions = Record<
    'resend' | 'email' | 'cancel' | 'recover' | 'privilege' | 'deactivate' | 'reactivate',
    (user: ServerUser) => void | Promise<void>
>;

type MenuItem = { action: keyof UserActions; label: string; destructive?: boolean };

function menuOf({ status, isAdmin }: ServerUser): MenuItem[] {
    if (status === 'invited') {
        return [
            { action: 'resend', label: 'New invitation link' },
            { action: 'email', label: 'Correct the email' },
            { action: 'cancel', label: 'Cancel the invitation', destructive: true },
        ];
    }
    if (status === 'deactivated') {
        return [{ action: 'reactivate', label: 'Reactivate' }];
    }
    return [
        { action: 'recover', label: 'Access recovery link' },
        { action: 'email', label: 'Change the email' },
        { action: 'privilege', label: isAdmin ? 'Take server admin' : 'Make server admin', destructive: isAdmin },
        { action: 'deactivate', label: 'Deactivate', destructive: true },
    ];
}

function invitationNote({ invitationExpiresAt: until }: ServerUser): string {
    if (!until) {
        return 'No link: make a new one';
    }
    return until <= new Date() ? 'Link expired: make a new one' : `Link until ${formatDateTime(until)}`;
}

function UserList({ users, myId, actions }: { users: ServerUser[]; myId: string; actions: UserActions }) {
    return (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {users.map(user => (
                <li key={user.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <div className="grid min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-medium">{user.name}</span>
                            {user.id === myId && <span className="text-xs text-muted-foreground">you</span>}
                            {user.isAdmin && (
                                <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium whitespace-nowrap">
                                    Server admin
                                </span>
                            )}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                        {user.status === 'invited' && <span className="text-xs text-muted-foreground">{invitationNote(user)}</span>}
                    </div>
                    <UserStatusBadge status={user.status} />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label={`Actions for ${user.name}`}>
                                <Ellipsis />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-52">
                            {menuOf(user).map(({ action, label, destructive }) => (
                                <DropdownMenuItem
                                    key={action}
                                    variant={destructive ? 'destructive' : 'default'}
                                    onSelect={() => void actions[action](user)}
                                >
                                    {label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </li>
            ))}
        </ul>
    );
}
