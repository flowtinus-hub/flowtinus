import { useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { ResourceView } from '@/components/resource-view';
import { Button } from '@/components/ui/button';
import { methodName, type UserSession } from '@/data/sessions/session';
import { endOtherSessions, endSession } from '@/data/sessions/sessions-api';
import { useProviders, type SignInProvider } from '@/data/sessions/sign-in-methods';
import type { useResource } from '@/data/use-resource';
import { browserName } from '@/lib/browser-name';
import { formatDateTime } from '@/lib/format';
import { relativeTime } from '@/lib/relative-time';

export function SessionList({ sessions }: { sessions: ReturnType<typeof useResource<UserSession[]>> }) {
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const providers = useProviders();
    const end = (session: UserSession) =>
        setConfirm({
            title: 'End this session?',
            description: `${browserName(session.userAgent)} is signed out within seconds. What is not saved there may be lost.`,
            confirmLabel: 'End session',
            busyLabel: 'Ending...',
            destructive: true,
            onConfirm: () => sessions.run(endSession(session.id)),
        });
    const endOthers = () =>
        setConfirm({
            title: 'End all your other sessions?',
            description: 'Every other browser is signed out within seconds. What is not saved there may be lost.',
            confirmLabel: 'End other sessions',
            busyLabel: 'Ending...',
            destructive: true,
            onConfirm: () => sessions.run(endOtherSessions()),
        });

    return (
        <>
            <ResourceView
                state={sessions.state}
                onRetry={() => void sessions.reload()}
                empty={{ icon: MonitorSmartphone, text: 'No sessions.' }}
                isEmpty={items => items.length === 0}
            >
                {items => (
                    <>
                        <ul className="divide-y overflow-hidden rounded-lg border">
                            {items.map(session => (
                                <SessionRow key={session.id} session={session} providers={providers} onEnd={() => end(session)} />
                            ))}
                        </ul>
                        {items.some(session => !session.current) && (
                            <Button variant="outline" className="justify-self-start" onClick={endOthers}>
                                End all other sessions
                            </Button>
                        )}
                    </>
                )}
            </ResourceView>
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
        </>
    );
}

function SessionRow({ session, providers, onEnd }: { session: UserSession; providers: SignInProvider[]; onEnd: () => void }) {
    const browser = browserName(session.userAgent);
    return (
        <li className="flex items-center gap-3 px-4 py-3">
            <MonitorSmartphone className="size-5 shrink-0 text-muted-foreground" />
            <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-sm font-medium" title={session.userAgent ?? undefined}>
                    {browser}
                </span>
                <span className="text-xs text-muted-foreground">
                    {methodName(session.method, providers)}
                    {' · '}
                    <span title={formatDateTime(session.createdAt)}>signed in {relativeTime(session.createdAt)}</span>
                    {' · '}
                    <span title={formatDateTime(session.lastUsedAt)}>last used {relativeTime(session.lastUsedAt)}</span>
                </span>
            </div>
            {session.current ? (
                <span className="text-xs text-muted-foreground">This browser</span>
            ) : (
                <Button variant="ghost" size="sm" aria-label={`End the session of ${browser}`} onClick={onEnd}>
                    End
                </Button>
            )}
        </li>
    );
}
