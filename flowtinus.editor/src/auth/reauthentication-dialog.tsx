import { useState, type FormEvent } from 'react';
import { ProviderWindowButtons } from '@/components/provider-window-buttons';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getOwnMethods, startFromSession } from '@/data/sessions/sign-in-methods';
import { useResource } from '@/data/use-resource';
import { api } from '@/lib/api';
import { answerIdentity, useIdentityAsked } from './reauthentication';
import { currentSession } from './session';

export function ReauthenticationDialog({ email }: { email: string }) {
    const asked = useIdentityAsked();
    return (
        <Dialog open={asked} onOpenChange={open => !open && answerIdentity(false)}>
            <DialogContent className="sm:max-w-sm">{asked && <Reauthentication email={email} />}</DialogContent>
        </Dialog>
    );
}

function Reauthentication({ email }: { email: string }) {
    const { state, reload } = useResource('own-methods', getOwnMethods);
    if (state.status !== 'ready') {
        return (
            <div className="grid gap-4">
                <DialogHeader>
                    <DialogTitle>Confirm it is you</DialogTitle>
                    <DialogDescription>{state.status === 'error' ? state.error.message : 'Loading...'}</DialogDescription>
                </DialogHeader>
                {state.status === 'error' && (
                    <Button type="button" variant="outline" onClick={() => void reload()}>
                        Try again
                    </Button>
                )}
            </div>
        );
    }

    const { password, identities } = state.value;
    const providers = [...new Map(identities.map(({ method, name }) => [method, { id: method, name }])).values()];
    const start = async (provider: string, next?: string) => {
        const started = await startFromSession('reauthenticate', provider, next);
        if (currentSession().status !== 'active') {
            answerIdentity(false);
        }
        return started;
    };
    return (
        <div className="grid gap-4">
            <DialogHeader>
                <DialogTitle>Confirm it is you</DialogTitle>
                <DialogDescription>
                    {password ? `Enter the password of ${email} to go on.` : `Sign in again as ${email} to go on.`}
                </DialogDescription>
            </DialogHeader>
            {password && <ReauthenticationForm email={email} />}
            <ProviderWindowButtons
                purpose="reauthentication"
                providers={providers}
                start={start}
                divided={password}
                onDone={() => answerIdentity(true)}
            />
            {!password && (
                <Button type="button" variant="ghost" onClick={() => answerIdentity(false)}>
                    Cancel
                </Button>
            )}
        </div>
    );
}

function ReauthenticationForm({ email }: { email: string }) {
    const [password, setPassword] = useState('');
    const [failure, setFailure] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setFailure('');
        const result = await api('/auth/reauthenticate', { method: 'POST', body: { password } });
        setBusy(false);
        if (result.ok) {
            answerIdentity(true);
        } else if (currentSession().status !== 'active') {
            answerIdentity(false);
        } else {
            setPassword('');
            setFailure(result.error.message);
        }
    };

    return (
        <form className="grid gap-4" onSubmit={event => void submit(event)}>
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <div className="grid gap-2">
                <Label htmlFor="reauthentication-password">Password</Label>
                <Input
                    id="reauthentication-password"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                    required
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                />
            </div>
            {failure && (
                <p className="text-sm text-destructive" role="alert">
                    {failure}
                </p>
            )}
            <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => answerIdentity(false)}>
                    Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                    {busy ? 'Checking...' : 'Continue'}
                </Button>
            </div>
        </form>
    );
}
