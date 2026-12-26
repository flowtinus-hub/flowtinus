import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Boxes, LogIn } from 'lucide-react';
import { projectsPath, workspaceSettingsPath } from '@/app/paths';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { useResource } from '@/data/use-resource';
import { enterWorkspace, listServerWorkspaces, type ServerWorkspace } from '@/data/workspaces/server-workspaces-api';
import { useMe } from '@/data/workspaces/use-workspace';

export function OtherWorkspaces({ myId }: { myId: string }) {
    const navigate = useNavigate();
    const { reload: reloadMe } = useMe();
    const workspaces = useResource('server-workspaces', listServerWorkspaces);
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const othersOf = (items: ServerWorkspace[]) =>
        items.filter(({ members }) => !members.some(member => member.role === 'admin' && member.userId === myId));

    const enter = ({ id, name, handle, archived }: ServerWorkspace) =>
        setConfirm({
            title: `Enter ${name} as an admin?`,
            description: 'You become one of its admins, with access to all it holds. Its members see you there, and the audit records it.',
            confirmLabel: 'Enter as an admin',
            busyLabel: 'Entering...',
            onConfirm: async () => {
                const result = await workspaces.run(enterWorkspace(id));
                if (result.ok) {
                    await reloadMe();
                    void navigate(archived ? workspaceSettingsPath(handle) : projectsPath(handle));
                }
                return result;
            },
        });

    return (
        <>
            <p className="text-sm text-muted-foreground">
                Workspaces of this server that you do not administer. Enter one when it needs an admin.
            </p>
            <ResourceView
                state={workspaces.state}
                onRetry={() => void workspaces.reload()}
                empty={{ icon: Boxes, text: 'You already administer every workspace of this server.' }}
                isEmpty={value => othersOf(value.items).length === 0}
            >
                {value => (
                    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                        {othersOf(value.items).map(workspace => (
                            <WorkspaceRow key={workspace.id} workspace={workspace} onEnter={() => enter(workspace)} />
                        ))}
                    </ul>
                )}
            </ResourceView>
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
        </>
    );
}

function WorkspaceRow({ workspace, onEnter }: { workspace: ServerWorkspace; onEnter: () => void }) {
    const { handle, name, archived, members } = workspace;
    const administered = members.some(member => member.role === 'admin' && member.status === 'active');
    return (
        <li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span className="font-medium">{name}</span>
                <span className="font-mono text-xs text-muted-foreground">{handle}</span>
                {archived && <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Archived</span>}
                {!administered && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                        No active admin
                    </span>
                )}
            </span>
            <Button variant="outline" size="sm" onClick={onEnter}>
                <LogIn /> Enter as an admin
            </Button>
        </li>
    );
}
