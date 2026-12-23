import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getOwnMethods, type SignInProvider } from '@/data/sessions/sign-in-methods';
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
    const { state } = useResource('own-methods', getOwnMethods);
    if (state.status === 'ready' && !state.value.password) {
        return <SignInAgain providers={state.value.providers} />;
    }
    return state.status === 'loading' ? <DialogTitle>Confirm it is you</DialogTitle> : <ReauthenticationForm email={email} />;
}

function SignInAgain({ providers }: { providers: SignInProvider[] }) {
    const names = providers.map(({ name }) => name).join(' or ');
    return (
        <div className="grid gap-4">
            <DialogHeader>
                <DialogTitle>Sign in again to go on</DialogTitle>
                <DialogDescription>
                    This is only for someone who authenticated in the last 10 minutes. Sign out of Flowtinus and of{' '}
                    {names || 'your provider'}, sign in again and come back here. If it is still refused, the provider does not say when you
                    authenticated.
                </DialogDescription>
            </DialogHeader>
            <DialogFooter>
                <Button type="button" onClick={() => answerIdentity(false)}>
                    Close
                </Button>
            </DialogFooter>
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
            <DialogHeader>
                <DialogTitle>Confirm it is you</DialogTitle>
                <DialogDescription>Enter the password of {email} to go on.</DialogDescription>
            </DialogHeader>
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
            <DialogFooter>
                <Button type="button" variant="outline" onClick={() => answerIdentity(false)}>
                    Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                    {busy ? 'Checking...' : 'Continue'}
                </Button>
            </DialogFooter>
        </form>
    );
}
