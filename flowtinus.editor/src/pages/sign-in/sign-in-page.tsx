import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { pageAfter, type IsPage } from '@/app/page-after';
import { SETUP_PATH } from '@/app/paths';
import { ProviderButtons } from '@/components/provider-buttons';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { refusalText, useSignInMethods } from '@/data/sessions/sign-in-methods';
import { getSetup } from '@/data/setup-api';
import { useResource } from '@/data/use-resource';
import { useMe } from '@/data/workspaces/use-workspace';
import { PublicPage } from '@/layout/public-page';
import { RetryPage } from '@/layout/retry-page';
import { api } from '@/lib/api';
import { loadAfresh } from '@/lib/load-afresh';

export function SignInPage({ isPage }: { isPage: IsPage }) {
    const [params] = useSearchParams();
    const { state } = useMe();
    const { state: setup } = useResource('setup', getSetup);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [failure, setFailure] = useState(refusalText(params.get('refused')));
    const { state: methods, reload: reloadMethods } = useSignInMethods();
    const [busy, setBusy] = useState(false);
    const after = pageAfter(params.get('next'), isPage);
    const path = `${after.pathname}${after.search}${after.hash}`;

    if (state.status === 'ready') {
        return <Navigate to={after} replace />;
    }

    if (state.status === 'loading' || setup.status === 'loading' || methods.status === 'loading') {
        return null;
    }
    if (setup.status === 'ready' && setup.value.open) {
        return (
            <PublicPage title="Sign in to Flowtinus">
                <div className="grid gap-4">
                    <p className="text-sm text-muted-foreground">
                        This server has no server admin yet. Nobody can sign in before it is set up.
                    </p>
                    <Button asChild>
                        <Link to={SETUP_PATH}>Set it up</Link>
                    </Button>
                </div>
            </PublicPage>
        );
    }
    if (methods.status === 'error') {
        return <RetryPage title="Sign in to Flowtinus" message={methods.error.message} onRetry={reloadMethods} />;
    }

    const { password: withPassword, providers } = methods.value;
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setFailure('');
        const result = await api('/auth/password', { method: 'POST', body: { email, password } });
        if (result.ok) {
            loadAfresh(path);
            return;
        }
        setBusy(false);
        setPassword('');
        setFailure(result.error.message);
    };

    return (
        <PublicPage title="Sign in to Flowtinus">
            <div className="grid gap-4">
                <Refusal text={failure} />
                {withPassword && (
                    <form className="grid gap-4" onSubmit={event => void submit(event)}>
                        <div className="grid gap-2">
                            <Label htmlFor="email">Email</Label>
                            <Input
                                id="email"
                                type="email"
                                autoComplete="username"
                                autoFocus
                                required
                                value={email}
                                onChange={event => setEmail(event.target.value)}
                            />
                        </div>
                        <div className="grid gap-2">
                            <Label htmlFor="password">Password</Label>
                            <Input
                                id="password"
                                type="password"
                                autoComplete="current-password"
                                required
                                value={password}
                                onChange={event => setPassword(event.target.value)}
                            />
                        </div>
                        <Button type="submit" disabled={busy}>
                            {busy ? 'Signing in...' : 'Sign in'}
                        </Button>
                    </form>
                )}
                <ProviderButtons
                    providers={providers}
                    start={{ purpose: 'sign-in', next: path }}
                    divided={withPassword}
                    onRefused={error => setFailure(error.message)}
                />
            </div>
        </PublicPage>
    );
}
