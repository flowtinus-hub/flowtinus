import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { TriangleAlert } from 'lucide-react';
import { EMERGENCY_PATH, SIGN_IN_PATH } from '@/app/paths';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { PasswordField } from '@/components/password-field';
import { ProviderButtonList } from '@/components/provider-buttons';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { endEmergencySession, getEmergencySession, nameServerAdmin, openEmergencySession, readEmergencyLink, recoverWithPassword, recoverWithProvider, type EmergencySession, type EmergencyUser } from '@/data/emergency-api';
import { refusalText, useSignInMethods, type SignInMethods, type SignInProvider } from '@/data/sessions/sign-in-methods';
import { useResource } from '@/data/use-resource';
import { useMe } from '@/data/workspaces/use-workspace';
import { PublicPage } from '@/layout/public-page';
import { RetryPage } from '@/layout/retry-page';
import type { ApiError, ApiResult } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const TITLE = 'Emergency recovery';

export function EmergencyPage() {
    const token = useLocation().hash.slice(1);
    return token ? <OpenLink key={token} token={token} /> : <InSession />;
}

function NotOpen({ error, onRetry, children }: { error: ApiError; onRetry: () => Promise<void>; children?: ReactNode }) {
    // a local server has no emergency recovery
    if (error.code === 'conflict') {
        return <Navigate to="/" replace />;
    }
    if (error.code !== 'not-found' && error.code !== 'validation') {
        return <RetryPage title={TITLE} message={error.message} onRetry={onRetry} />;
    }
    return (
        <PublicPage title={TITLE}>
            <div className="grid gap-4">
                {children}
                <p className="text-sm text-muted-foreground">{error.message}</p>
                <p className="text-sm text-muted-foreground">
                    For a new link, run{' '}
                    <code className="font-mono break-words text-foreground">bun run emergency-recovery &lt;email&gt;</code> on the server.
                </p>
                <SignInButton />
            </div>
        </PublicPage>
    );
}

/** a full load: nothing in memory from before */
const SignInButton = () => (
    <Button variant="outline" onClick={() => window.location.replace(SIGN_IN_PATH)}>
        Sign in
    </Button>
);

const Person = ({ user: { name, email, status, isAdmin } }: { user: EmergencyUser }) => (
    <p className="text-sm break-words">
        <span className="font-medium">{name}</span>
        <span className="block text-muted-foreground">{email}</span>
        <span className="block text-muted-foreground">
            {status === 'active' ? 'Active' : 'Deactivated'}, {isAdmin ? 'a server admin' : 'not a server admin'}
        </span>
    </p>
);

function OpenLink({ token }: { token: string }) {
    const { state, reload } = useResource('link', () => readEmergencyLink(token));
    const me = useMe().state;
    const [failure, setFailure] = useState('');
    const [busy, setBusy] = useState(false);
    if (state.status === 'loading') {
        return null;
    }
    if (state.status === 'error') {
        return <NotOpen error={state.error} onRetry={reload} />;
    }

    const open = async () => {
        setBusy(true);
        const result = await openEmergencySession(token);
        if (result.ok) {
            window.location.replace(EMERGENCY_PATH);
            return;
        }
        setBusy(false);
        setFailure(result.error.message);
    };
    return (
        <PublicPage title={TITLE}>
            <div className="grid gap-4">
                <p className="text-sm text-muted-foreground">
                    This link opens a session of 1 hour that can only recover this user&apos;s access and make them a server admin. Opening
                    it uses up the link, and changes nothing of the user.
                </p>
                <Person user={state.value} />
                {me.status === 'ready' && (
                    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm break-words text-amber-900 dark:text-amber-200">
                        This browser is signed in as {me.me.email}. Opening ends that session.
                    </p>
                )}
                <Refusal text={failure} />
                <Button disabled={busy} onClick={() => void open()}>
                    {busy ? 'Opening...' : 'Open the emergency session'}
                </Button>
            </div>
        </PublicPage>
    );
}

function InSession() {
    const session = useResource('emergency-session', getEmergencySession);
    const methods = useSignInMethods();
    const [params] = useSearchParams();
    const { state, reload } = session;
    useEffect(() => {
        if (state.status !== 'ready') {
            return;
        }
        const timer = setTimeout(() => void reload(), state.value.secondsLeft * 1_000);
        return () => clearTimeout(timer);
    }, [state]);

    if (state.status === 'loading' || methods.state.status === 'loading') {
        return null;
    }
    if (state.status === 'error') {
        return (
            <NotOpen error={state.error} onRetry={reload}>
                <Refusal text={refusalText(params.get('refused'))} />
            </NotOpen>
        );
    }
    if (methods.state.status === 'error') {
        return <RetryPage title={TITLE} message={methods.state.error.message} onRetry={methods.reload} />;
    }
    return <Actions session={state.value} methods={methods.state.value} run={session.run} reload={reload} />;
}

type ActionsProps = {
    session: EmergencySession;
    methods: SignInMethods;
    run: <R>(change: Promise<ApiResult<R>>) => Promise<ApiResult<R>>;
    reload: () => Promise<void>;
};

function Actions({ session: { user, expiresAt }, methods, run, reload }: ActionsProps) {
    const [params, setParams] = useSearchParams();
    const [asked, setAsked] = useState<ConfirmTarget | null>(null);
    const { name, status, isAdmin } = user;
    const deactivated = status !== 'active';

    const unlessOver = async <R,>(result: ApiResult<R>): Promise<ApiResult<R>> => {
        if (!result.ok && result.error.code === 'not-found') {
            await reload();
        }
        return result;
    };
    const change = async (work: Promise<ApiResult<unknown>>) => unlessOver(await run(work));

    const recovery = {
        title: `Recover the access of ${name}?`,
        warning: `Every session ${name} has ends.${deactivated ? ' They are active again, with the workspaces they had.' : ''}`,
    };
    const askPassword = (password: string, onDone: () => void) =>
        setAsked({
            ...recovery,
            description: 'The password you typed takes the place of the one they had, if any.',
            confirmLabel: 'Set the password',
            busyLabel: 'Setting...',
            onConfirm: async () => {
                const result = await change(recoverWithPassword(password));
                if (result.ok) {
                    onDone();
                    setParams({ done: 'true' }, { replace: true });
                }
                return result;
            },
        });
    const askProvider = (provider: SignInProvider) =>
        setAsked({
            ...recovery,
            description: `You go to ${provider.name}. The identity you sign in with there becomes a way for ${name} to sign in here.`,
            confirmLabel: `Continue with ${provider.name}`,
            busyLabel: 'Going...',
            onConfirm: async () => {
                const result = await unlessOver(await recoverWithProvider(provider.id));
                if (result.ok) {
                    window.location.assign(result.value.url);
                }
                return result;
            },
        });
    const askServerAdmin = () =>
        setAsked({
            title: `Make ${name} a server admin?`,
            description: 'They manage the users of this server and create its workspaces. It is recorded in the audit.',
            confirmLabel: 'Make a server admin',
            busyLabel: 'Saving...',
            onConfirm: () => change(nameServerAdmin()),
        });
    const askEnd = () =>
        setAsked({
            title: 'End the emergency session?',
            description: 'Its link was used up: to come back you need a new one, made on the server.',
            confirmLabel: 'End the session',
            busyLabel: 'Ending...',
            destructive: true,
            onConfirm: async () => {
                const result = await endEmergencySession();
                if (result.ok) {
                    window.location.replace(SIGN_IN_PATH);
                }
                return unlessOver(result);
            },
        });

    const notice = (
        <div
            role="status"
            className="flex items-start gap-2 border-b border-amber-500/50 bg-amber-100 px-4 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">
                Emergency session, until {formatDateTime(expiresAt)}. It only recovers the access of {name} and makes them a server admin.
            </span>
        </div>
    );
    return (
        <PublicPage title={TITLE} notice={notice}>
            <div className="grid gap-6">
                <Person user={user} />
                <Refusal text={refusalText(params.get('refused'))} />
                {params.has('done') && !deactivated && (
                    <p role="status" className="rounded-md border px-3 py-2 text-sm">
                        Access recovered: {name} can sign in the way you just chose.
                    </p>
                )}
                <section className="grid gap-3">
                    <h2 className="font-medium">Recover access</h2>
                    {methods.password && <PasswordForm email={user.email} onSubmit={askPassword} />}
                    <ProviderButtonList providers={methods.providers} divided={methods.password} going={null} onGo={askProvider} />
                </section>
                <section className="grid gap-3">
                    <h2 className="font-medium">Server admin</h2>
                    {isAdmin ? (
                        <p className="text-sm text-muted-foreground">{name} is a server admin.</p>
                    ) : (
                        <>
                            {deactivated && <p className="text-sm text-muted-foreground">Recover their access first.</p>}
                            <Button variant="outline" disabled={deactivated} onClick={askServerAdmin}>
                                Make a server admin
                            </Button>
                        </>
                    )}
                </section>
                <section className="grid gap-3 border-t pt-4">
                    <p className="text-sm text-muted-foreground">Signing in here ends this emergency session: finish first.</p>
                    <SignInButton />
                    <Button variant="ghost" onClick={askEnd}>
                        End the emergency session
                    </Button>
                </section>
            </div>
            <ConfirmDialog target={asked} onClose={() => setAsked(null)} />
        </PublicPage>
    );
}

function PasswordForm({ email, onSubmit }: { email: string; onSubmit: (password: string, onDone: () => void) => void }) {
    const [password, setPassword] = useState('');
    const [again, setAgain] = useState('');
    const [different, setDifferent] = useState(false);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        setDifferent(again !== password);
        if (again === password) {
            onSubmit(password, () => {
                setPassword('');
                setAgain('');
            });
        }
    };
    return (
        <form className="grid gap-4" noValidate onSubmit={submit}>
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <PasswordField id="password" label="New password" value={password} onChange={setPassword} />
            <p className="-mt-2 text-xs text-muted-foreground">15 characters or more: a few words are fine.</p>
            <PasswordField
                id="again"
                label="New password again"
                value={again}
                error={different ? 'The two passwords are not the same.' : undefined}
                onChange={setAgain}
            />
            <Button type="submit" disabled={!password}>
                Set the password
            </Button>
        </form>
    );
}
