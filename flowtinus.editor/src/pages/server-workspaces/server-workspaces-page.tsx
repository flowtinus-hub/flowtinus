import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Boxes, LogIn } from 'lucide-react';
import { projectsPath, workspaceSettingsPath } from '@/app/paths';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { UserStatusBadge } from '@/components/user-status-badge';
import { useResource } from '@/data/use-resource';
import { enterWorkspace, listServerWorkspaces, type ServerWorkspace } from '@/data/workspaces/server-workspaces-api';
import { useMe } from '@/data/workspaces/use-workspace';
import { ROLE_LABEL } from '@/data/workspaces/workspace';
import { useLocalServer } from '@/lib/server-connection';

export function ServerWorkspacesPage() {
    const local = useLocalServer();
    const { state: meState, reload: reloadMe } = useMe();
    const workspaces = useResource('server-workspaces', listServerWorkspaces);
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const myId = meState.status === 'ready' ? meState.me.id : '';

    if (local) {
        return <Navigate to="/" replace />;
    }

    const enter = ({ id, name }: ServerWorkspace) =>
        setConfirm({
            title: `Enter ${name} as an admin?`,
            description: 'You become one of its admins, with access to all it holds. Its members see you there, and the audit records it.',
            confirmLabel: 'Enter as an admin',
            busyLabel: 'Entering...',
            onConfirm: async () => {
                const result = await workspaces.run(enterWorkspace(id));
                if (result.ok) {
                    await reloadMe();
                }
                return result;
            },
        });

    return (
        <div className="mx-auto flex w-full max-w-screen-2xl flex-1 flex-col gap-6">
            <header className="grid gap-1.5">
                <h1 className="text-2xl font-semibold tracking-tight">All workspaces</h1>
                <p className="text-sm text-muted-foreground">
                    Every workspace of this server and its members. What a workspace holds is for its members only.
                </p>
            </header>
            <ResourceView
                state={workspaces.state}
                onRetry={() => void workspaces.reload()}
                empty={{ icon: Boxes, text: 'No workspaces yet.' }}
                isEmpty={value => value.items.length === 0}
            >
                {value => (
                    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                        {value.items.map(workspace => (
                            <WorkspaceRow key={workspace.id} workspace={workspace} myId={myId} onEnter={() => enter(workspace)} />
                        ))}
                    </ul>
                )}
            </ResourceView>
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
        </div>
    );
}

function WorkspaceRow({ workspace, myId, onEnter }: { workspace: ServerWorkspace; myId: string; onEnter: () => void }) {
    const { handle, name, archived, members } = workspace;
    const administered = members.some(member => member.role === 'admin' && member.status === 'active');
    const mine = members.some(member => member.role === 'admin' && member.userId === myId);
    return (
        <li className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
            <div className="grid min-w-0 flex-1 gap-2">
                <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{name}</span>
                    <span className="font-mono text-xs text-muted-foreground">{handle}</span>
                    {archived && <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Archived</span>}
                    {!administered && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                            No active admin
                        </span>
                    )}
                </span>
                <ul className="grid gap-1 text-xs text-muted-foreground">
                    {members.map(member => (
                        <li key={member.userId} className="flex flex-wrap items-center gap-2">
                            <span className="text-foreground">{member.name}</span>
                            <span>{member.email}</span>
                            <span>{ROLE_LABEL[member.role]}</span>
                            {member.status !== 'active' && <UserStatusBadge status={member.status} />}
                        </li>
                    ))}
                    {members.length === 0 && <li>No members</li>}
                </ul>
            </div>
            {mine ? (
                <Button variant="outline" size="sm" asChild>
                    <Link to={archived ? workspaceSettingsPath(handle) : projectsPath(handle)}>Open</Link>
                </Button>
            ) : (
                <Button variant="outline" size="sm" onClick={onEnter}>
                    <LogIn /> Enter as an admin
                </Button>
            )}
        </li>
    );
}
