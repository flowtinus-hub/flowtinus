import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { RotateCw, UserRoundX, WifiOff } from 'lucide-react';
import { signInPath } from '@/app/paths';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useMe } from '@/data/workspaces/use-workspace';
import { useHasSignIn, useServerConnection } from '@/lib/server-connection';
import { checkWhileVisible, renewWhileUsed } from './session-renewal';
import { ReauthenticationDialog } from './reauthentication-dialog';
import { leaveClosedPage, leaveToSignIn, useSession } from './session';

function SessionEndedDialog({ unsent, email }: { unsent: boolean; email: string }) {
    return (
        <AlertDialog open>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>You are signed out</AlertDialogTitle>
                    <AlertDialogDescription>
                        Your session ended. To keep this page as it is, sign in as {email} in another tab: this one goes on by itself.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {unsent && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
                        This page has changes that are not saved. Leaving it loses them.
                    </div>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel onClick={() => leaveToSignIn()}>
                        {unsent ? 'Leave without saving' : 'Sign in here'}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        onClick={event => {
                            event.preventDefault();
                            window.open(signInPath(), '_blank', 'noopener');
                        }}
                    >
                        Sign in in another tab
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

function ClosedPage({ title }: { title: string }) {
    return (
        <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
            <UserRoundX className="size-8 text-muted-foreground" />
            <h1 className="text-lg font-semibold">{title}</h1>
            <p className="max-w-md text-sm text-muted-foreground">This page had changes that were not saved. They are gone.</p>
            <Button onClick={leaveClosedPage}>Continue</Button>
        </div>
    );
}

export function SignedIn() {
    const { state, reload } = useMe();
    const session = useSession();
    const { pathname, search, hash } = useLocation();
    const online = useServerConnection().state === 'online';
    const hasSignIn = useHasSignIn();
    useEffect(() => (hasSignIn ? renewWhileUsed() : undefined), [hasSignIn]);
    const checkSession = hasSignIn && online && state.status === 'ready' && session.status === 'active';
    useEffect(() => (checkSession ? checkWhileVisible() : undefined), [checkSession]);
    const failed = state.status === 'error' && state.error.code !== 'unauthenticated';
    useEffect(() => {
        if (online && failed) {
            void reload();
        }
    }, [online, failed, reload]);

    if (session.status === 'another-user') {
        return <ClosedPage title="Another user signed in in this browser" />;
    }
    if (session.status === 'signed-out') {
        return <ClosedPage title="You signed out in another tab" />;
    }
    if (session.status === 'leaving' || state.status === 'loading') {
        return null;
    }
    if (state.status === 'error') {
        if (!failed) {
            return <Navigate to={signInPath(`${pathname}${search}${hash}`)} replace />;
        }
        return (
            <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
                <WifiOff className="size-8 text-destructive" />
                <p className="text-sm text-muted-foreground">{state.error.message}</p>
                <Button variant="outline" onClick={() => void reload()}>
                    <RotateCw /> Try again
                </Button>
            </div>
        );
    }
    return (
        <>
            <Outlet />
            <ReauthenticationDialog email={state.me.email} />
            {session.status === 'ended' && <SessionEndedDialog unsent={session.unsent} email={state.me.email} />}
        </>
    );
}
