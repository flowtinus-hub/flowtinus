import { useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { ProviderWindowButtons } from '@/components/provider-window-buttons';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { startFromSession, unlinkIdentity, type LinkedIdentity, type OwnMethods, type SignInProvider } from '@/data/sessions/sign-in-methods';
import type { ApiResult } from '@/lib/api';
import { formatDate } from '@/lib/format';

type Props = {
    own: OwnMethods;
    providers: SignInProvider[];
    onLinked: () => void;
    onUnlink: (change: Promise<ApiResult<unknown>>) => Promise<ApiResult<unknown>>;
};

export function IdentityList({ own, providers, onLinked, onUnlink }: Props) {
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const [linking, setLinking] = useState<{ provider: SignInProvider; url: string } | null>(null);
    const [starting, setStarting] = useState(false);
    const [failure, setFailure] = useState('');
    const { password, identities } = own;
    const isLast = !password && identities.length === 1;
    const notLinked = providers.filter(({ id }) => !identities.some(({ method }) => method === id));

    const link = async (provider: SignInProvider) => {
        setStarting(true);
        setFailure('');
        const started = await startFromSession('link', provider.id);
        setStarting(false);
        if (started.ok) {
            setLinking({ provider, url: started.value.url });
        } else {
            setFailure(started.error.message);
        }
    };
    const unlink = ({ id, name }: LinkedIdentity) =>
        setConfirm({
            title: `Unlink ${name}?`,
            description: `You no longer sign in with it, and your other sessions opened through ${name} end: what is not saved there may be lost.`,
            confirmLabel: 'Unlink',
            busyLabel: 'Unlinking...',
            destructive: true,
            onConfirm: () => onUnlink(unlinkIdentity(id)),
        });

    if (identities.length === 0 && providers.length === 0) {
        return null;
    }
    return (
        <>
            <ul className="divide-y overflow-hidden rounded-lg border">
                {identities.map(identity => (
                    <li key={identity.id} className="flex items-center gap-3 px-4 py-3">
                        <KeyRound className="size-5 shrink-0 text-muted-foreground" />
                        <div className="grid min-w-0 flex-1 gap-0.5">
                            <span className="text-sm font-medium break-words">{identity.name}</span>
                            <span className="text-xs text-muted-foreground">
                                Linked {formatDate(identity.linkedAt)}
                                {isLast && ' · your only way to sign in: add another to unlink it'}
                            </span>
                        </div>
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Unlink ${identity.name}`}
                            disabled={isLast}
                            onClick={() => unlink(identity)}
                        >
                            Unlink
                        </Button>
                    </li>
                ))}
                {notLinked.map(provider => (
                    <li key={provider.id} className="flex items-center gap-3 px-4 py-3">
                        <KeyRound className="size-5 shrink-0 text-muted-foreground/50" />
                        <div className="grid min-w-0 flex-1 gap-0.5">
                            <span className="text-sm break-words">{provider.name}</span>
                            <span className="text-xs text-muted-foreground">Not linked</span>
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Link ${provider.name}`}
                            disabled={starting}
                            onClick={() => void link(provider)}
                        >
                            Link
                        </Button>
                    </li>
                ))}
            </ul>
            <Refusal text={failure} />
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
            <Dialog open={linking !== null} onOpenChange={open => !open && setLinking(null)}>
                <DialogContent className="sm:max-w-sm">
                    {linking && (
                        <LinkIdentity
                            {...linking}
                            onDone={() => {
                                setLinking(null);
                                onLinked();
                            }}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}

function LinkIdentity({ provider, url, onDone }: { provider: SignInProvider; url: string; onDone: () => void }) {
    const ready = useRef<string | null>(url);
    const start = async (method: string, next?: string): Promise<ApiResult<{ url: string }>> => {
        const first = ready.current;
        ready.current = null;
        return first && !next ? { ok: true, value: { url: first } } : startFromSession('link', method, next);
    };
    return (
        <div className="grid gap-4">
            <DialogHeader>
                <DialogTitle>Link {provider.name}</DialogTitle>
                <DialogDescription>
                    Sign in there with the identity to link. From then on, whoever signs in with it enters here as you.
                </DialogDescription>
            </DialogHeader>
            <ProviderWindowButtons purpose="link" providers={[provider]} start={start} onDone={onDone} />
        </div>
    );
}
