import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { FolderKanban, KeyRound, Layers, Plug, Plus, Users } from 'lucide-react';
import { projectsPath, OTHER_WORKSPACES_PATH, workspaceSettingsPath, WORKSPACES_PATH } from '@/app/paths';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { useResource } from '@/data/use-resource';
import { useMe } from '@/data/workspaces/use-workspace';
import { ROLE_LABEL, type Workspace } from '@/data/workspaces/workspace';
import { listWorkspaces } from '@/data/workspaces/workspaces-api';
import { formatDate, formatDateTime } from '@/lib/format';
import { useServerKind } from '@/lib/server-connection';
import { cn } from '@/lib/utils';
import { ProjectIcon } from '@/pages/flows/project-icon';
import { NewWorkspaceDialog } from './new-workspace-dialog';
import { OtherWorkspaces } from './other-workspaces';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** what a workspace holds, for its card */
function summaryOf(w: Workspace) {
    const s = w.summary;
    return s
        ? [
              { icon: FolderKanban, text: plural(s.projects, 'project'), title: 'Active projects' },
              { icon: Plug, text: plural(s.connections, 'connection'), title: 'Connections' },
              {
                  icon: KeyRound,
                  text: `${plural(s.secrets, 'secret')} · ${plural(s.variables, 'variable')}`,
                  title: 'Secrets and Variables',
              },
              { icon: Users, text: plural(s.members, 'member'), title: 'Members' },
          ]
        : [];
}

/** A workspace in the list: a click opens its projects; an archived one opens its settings (to restore it). */
function WorkspaceCard({ workspace }: { workspace: Workspace }) {
    const archived = workspace.archivedAt !== null;
    return (
        <Card
            className={cn(
                'relative transition-colors hover:bg-accent/40 focus-within:ring-2 focus-within:ring-ring',
                archived && 'opacity-75',
            )}
        >
            <CardHeader className="flex items-start gap-3">
                <ProjectIcon icon={workspace.icon} color={workspace.color} className={cn(archived && 'grayscale')} />
                <div className="grid min-w-0 flex-1 gap-1">
                    <CardTitle className="truncate">
                        <Link
                            to={archived ? workspaceSettingsPath(workspace.handle) : projectsPath(workspace.handle)}
                            className="outline-none after:absolute after:inset-0 after:content-['']"
                        >
                            {workspace.name}
                        </Link>
                    </CardTitle>
                    <CardDescription className="line-clamp-2 h-10 leading-5" title={workspace.description || undefined}>
                        {workspace.description || 'No description'}
                    </CardDescription>
                </div>
                {workspace.gone && (
                    <span
                        className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                        title={`Its folder is not on the disk since ${formatDateTime(workspace.gone)}: it is no longer reconciled, and nothing of it is deleted`}
                    >
                        Gone from disk
                    </span>
                )}
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground" title="Your role here">
                    {ROLE_LABEL[workspace.role]}
                </span>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                {summaryOf(workspace).map(item => (
                    <span key={item.title} className="inline-flex items-center gap-1.5" title={item.title}>
                        <item.icon className="size-3.5" />
                        {item.text}
                    </span>
                ))}
            </CardContent>
            <CardFooter className="mt-auto justify-between text-xs text-muted-foreground/70">
                <span className="font-mono">/w/{workspace.handle}</span>
                <span>
                    {workspace.archivedAt ? `Archived ${formatDate(workspace.archivedAt)}` : `Created ${formatDate(workspace.createdAt)}`}
                </span>
            </CardFooter>
        </Card>
    );
}

const tabs = [
    { to: WORKSPACES_PATH, label: 'My workspaces' },
    { to: OTHER_WORKSPACES_PATH, label: 'Other workspaces' },
];

export function WorkspacesPage() {
    const [params, setParams] = useSearchParams();
    const status = params.get('status') === 'archived' ? 'archived' : 'active';
    const { state } = useMe();
    const [creating, setCreating] = useState(false);
    const me = state.status === 'ready' ? state.me : null;
    const administers = useServerKind() === 'server' && me?.isAdmin;
    const others = administers && params.get('tab') === 'others';
    const currentTab = others ? OTHER_WORKSPACES_PATH : WORKSPACES_PATH;

    return (
        <div className="mx-auto flex w-full max-w-screen-2xl flex-1 flex-col gap-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="text-2xl font-semibold tracking-tight">Workspaces</h1>
                <div className="flex gap-2">
                    {!others && (
                        <Button variant="outline" onClick={() => setParams(status === 'active' ? { status: 'archived' } : {})}>
                            {status === 'active' ? 'Archived' : 'Active'}
                        </Button>
                    )}
                    {me?.isAdmin && (
                        <Button onClick={() => setCreating(true)}>
                            <Plus /> New workspace
                        </Button>
                    )}
                </div>
            </div>

            {administers && (
                <nav aria-label="Workspaces" className="flex gap-1 shadow-[inset_0_-1px_0_var(--border)]">
                    {tabs.map(tab => (
                        <Link
                            key={tab.to}
                            to={tab.to}
                            aria-current={tab.to === currentTab ? 'page' : undefined}
                            className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground"
                        >
                            {tab.label}
                        </Link>
                    ))}
                </nav>
            )}
            {others ? <OtherWorkspaces myId={me.id} /> : <MyWorkspaces status={status} />}
            <NewWorkspaceDialog open={creating} onOpenChange={setCreating} />
        </div>
    );
}

function MyWorkspaces({ status }: { status: 'active' | 'archived' }) {
    const workspaces = useResource(`workspaces:${status}`, () => listWorkspaces(status));
    const { state } = useMe();
    const me = state.status === 'ready' ? state.me : null;
    const noWorkspace = `You are signed in as ${me?.email ?? ''}, but you are not a member of any workspace yet. ${
        me?.isAdmin ? 'Create one, or ask' : 'Ask'
    } an admin of a workspace to add you to it with this email.`;

    return (
        <ResourceView
            state={workspaces.state}
            onRetry={workspaces.reload}
            empty={{
                icon: Layers,
                text: status === 'active' ? noWorkspace : 'No archived workspaces.',
            }}
            isEmpty={items => items.length === 0}
        >
            {items => (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {items.map(w => (
                        <WorkspaceCard key={w.id} workspace={w} />
                    ))}
                </div>
            )}
        </ResourceView>
    );
}
