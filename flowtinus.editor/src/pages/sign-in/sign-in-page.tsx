import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useMe } from '@/data/workspaces/use-workspace';
import { ThemeToggle } from '@/layout/theme-toggle';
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
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [failure, setFailure] = useState('');
    const [busy, setBusy] = useState(false);
    const after = pageAfter(params.get('next'), isPage);

    if (state.status === 'loading') {
        return null;
    }
    if (state.status === 'ready') {
        return <Navigate to={{ pathname: after.pathname, search: after.search, hash: after.hash }} replace />;
    }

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
        <main className="relative flex min-h-svh items-center justify-center p-6">
            <div className="absolute top-4 right-4">
                <ThemeToggle />
            </div>
            <Card className="w-full max-w-sm">
                <CardHeader>
                    <CardTitle>
                        <h1 className="text-xl">Sign in to Flowtinus</h1>
                    </CardTitle>
                </CardHeader>
                <CardContent>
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
                        {failure && (
                            <p className="text-sm text-destructive" role="alert">
                                {failure}
                            </p>
                        )}
                        <Button type="submit" disabled={busy}>
                            {busy ? 'Signing in...' : 'Sign in'}
                        </Button>
                    </form>
                </CardContent>
            </Card>
        </main>
    );
}
