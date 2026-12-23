import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { SIGN_IN_PATH } from '@/app/paths';
import { PasswordField } from '@/components/password-field';
import { ProviderButtons } from '@/components/provider-buttons';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { refusalText, useSignInMethods, type SignInMethods } from '@/data/sessions/sign-in-methods';
import { useResource } from '@/data/use-resource';
import { confirmLink, readLink, type LinkKind } from '@/data/users/users-api';
import { useMe } from '@/data/workspaces/use-workspace';
import { PublicPage } from '@/layout/public-page';
import { RetryPage } from '@/layout/retry-page';
import type { ApiError } from '@/lib/api';

type LinkText = { title: string; about: ReactNode; password: string; submit: string; busy: string };

const TEXT: Record<LinkKind, LinkText> = {
    invitation: {
        title: 'Join Flowtinus',
        about: 'You were invited to this server.',
        password: 'Choose a password to sign in with.',
        submit: 'Accept the invitation',
        busy: 'Accepting...',
    },
    recovery: {
        title: 'Recover your access',
        about: 'Every session you have ends, and you sign in again.',
        password: 'Choose a new password.',
        submit: 'Set the password',
        busy: 'Setting...',
    },
};

export const InvitePage = () => <LinkPage kind="invitation" />;

export const RecoverPage = () => <LinkPage kind="recovery" />;

function LinkPage({ kind }: { kind: LinkKind }) {
    const token = useLocation().hash.slice(1);
    const [params] = useSearchParams();
    if (kind === 'recovery' && params.has('done')) {
        return <Recovered />;
    }
    const refused = params.get('refused');
    if (refused && !token) {
        return (
            <PublicPage title={TEXT[kind].title}>
                <div className="grid gap-4">
                    <Refusal text={refusalText(refused)} />
                    {refused !== 'link-void' && (
                        <p className="text-sm text-muted-foreground">
                            Your link was not used up: open it again to try once more or another way.
                        </p>
                    )}
                </div>
            </PublicPage>
        );
    }
    return <OpenedLink key={token} kind={kind} token={token} />;
}

const Recovered = () => (
    <PublicPage title="Access recovered">
        <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">Your sessions ended. Sign in the way you just chose.</p>
            {/* a full load: nothing in memory from before */}
            <Button onClick={() => window.location.replace(SIGN_IN_PATH)}>Sign in</Button>
        </div>
    </PublicPage>
);

function OpenedLink({ kind, token }: { kind: LinkKind; token: string }) {
    const link = useResource('link', () => readLink(kind, token));
    const methods = useSignInMethods();
    const { title } = TEXT[kind];
    const [recovered, setRecovered] = useState(false);

    if (recovered) {
        return <Recovered />;
    }
    if (link.state.status === 'loading' || methods.state.status === 'loading') {
        return null;
    }
    if (link.state.status === 'error') {
        const { code, message } = link.state.error;
        // a local server has no links
        if (code === 'conflict') {
            return <Navigate to="/" replace />;
        }
        const broken = code === 'validation' || code === 'not-found';
        return (
            <PublicPage title={broken ? 'This link is not valid' : title}>
                <div className="grid gap-4">
                    <p className="text-sm text-muted-foreground">
                        {code === 'validation' ? 'Part of the link is missing: open it as it was sent to you.' : message}
                    </p>
                    {broken ? (
                        <Button asChild variant="outline">
                            <Link to={SIGN_IN_PATH}>Sign in</Link>
                        </Button>
                    ) : (
                        <Button variant="outline" onClick={() => void link.reload()}>
                            Try again
                        </Button>
                    )}
                </div>
            </PublicPage>
        );
    }
    if (methods.state.status === 'error') {
        return <RetryPage title={title} message={methods.state.error.message} onRetry={methods.reload} />;
    }
    return (
        <LinkForm
            methods={methods.state.value}
            kind={kind}
            token={token}
            person={link.state.value}
            onDone={() => (kind === 'recovery' ? setRecovered(true) : window.location.replace('/'))}
        />
    );
}

type FormProps = { methods: SignInMethods; kind: LinkKind; token: string; person: { name: string; email: string }; onDone: () => void };

function LinkForm({ methods, kind, token, person, onDone }: FormProps) {
    const { state } = useMe();
    const [password, setPassword] = useState('');
    const [again, setAgain] = useState('');
    const [failure, setFailure] = useState<Pick<ApiError, 'message' | 'fields'> | null>(null);
    const [busy, setBusy] = useState(false);
    const { title, about, password: choose, submit: submitLabel, busy: busyLabel } = TEXT[kind];
    const errors = failure?.fields ?? {};
    const general = failure && Object.keys(errors).length === 0 ? failure.message : '';
    const other = kind === 'invitation' && state.status === 'ready' ? state.me.email : null;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (again !== password) {
            setFailure({ message: '', fields: { again: 'The two passwords are not the same.' } });
            return;
        }
        setBusy(true);
        setFailure(null);
        const result = await confirmLink(kind, token, password);
        if (result.ok) {
            onDone();
            return;
        }
        setBusy(false);
        setFailure(result.error);
    };

    return (
        <PublicPage title={title}>
            <div className="grid gap-4">
                <p className="text-sm text-muted-foreground">
                    {about} {methods.password && choose}
                </p>
                <p className="text-sm">
                    <span className="font-medium">{person.name}</span>
                    <span className="block text-muted-foreground">{person.email}</span>
                </p>
                {other && (
                    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
                        This browser is signed in as {other}. Accepting ends that session.
                    </p>
                )}
                <Refusal text={general} />
                {methods.password && (
                    <form className="grid gap-4" noValidate onSubmit={event => void submit(event)}>
                        <input type="email" autoComplete="username" value={person.email} readOnly hidden />
                        <PasswordField id="password" label="Password" value={password} error={errors.password} onChange={setPassword} />
                        <p className="-mt-2 text-xs text-muted-foreground">15 characters or more: a few words are fine.</p>
                        <PasswordField id="again" label="Password again" value={again} error={errors.again} onChange={setAgain} />
                        <Button type="submit" disabled={busy || !password}>
                            {busy ? busyLabel : submitLabel}
                        </Button>
                    </form>
                )}
                <ProviderButtons
                    providers={methods.providers}
                    start={{ purpose: kind, token }}
                    divided={methods.password}
                    onRefused={setFailure}
                />
            </div>
        </PublicPage>
    );
}
