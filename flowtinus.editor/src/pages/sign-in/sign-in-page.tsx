import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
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

/** the address a sign-in goes on to: whoever wrote the link may have put anything there */
function pageAfter(next: string | null, isPage: (pathname: string) => boolean): URL {
    const home = new URL('/', window.location.origin);
    if (!next || !URL.canParse(next, home)) {
        return home;
    }
    const url = new URL(next, home);
    return url.origin === home.origin && isPage(url.pathname) ? url : home;
}

export function SignInPage({ isPage }: { isPage: (pathname: string) => boolean }) {
    const [params] = useSearchParams();
    const { state } = useMe();
    const { state: setup } = useResource('setup', getSetup);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [failure, setFailure] = useState(refusalText(params.get('refused')));
    const { state: methods, reload: reloadMethods } = useSignInMethods();
    const [busy, setBusy] = useState(false);
    const after = pageAfter(params.get('next'), isPage);

    if (state.status === 'ready') {
        return <Navigate to={{ pathname: after.pathname, search: after.search, hash: after.hash }} replace />;
    }

    if (state.status === 'loading' || methods.status === 'loading') {
        return null;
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
            // a full load: nothing in memory from before the sign-in
            window.location.replace(after.href);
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
                    start={{ purpose: 'sign-in', next: `${after.pathname}${after.search}${after.hash}` }}
                    divided={withPassword}
                    onRefused={error => setFailure(error.message)}
                />
            </div>
            {setup.status === 'ready' && setup.value.open && (
                <p className="mt-4 text-sm text-muted-foreground">
                    This server has no server admin yet.{' '}
                    <Link to={SETUP_PATH} className="font-medium text-foreground underline underline-offset-4">
                        Set it up
                    </Link>
                </p>
            )}
        </PublicPage>
    );
}
