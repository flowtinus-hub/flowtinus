import { useState, type ComponentProps, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { SIGN_IN_PATH } from '@/app/paths';
import { ProviderButtons } from '@/components/provider-buttons';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getSetup, setUpServer, type FirstServerAdmin } from '@/data/setup-api';
import { refusalText, useSignInMethods, type SignInMethods } from '@/data/sessions/sign-in-methods';
import { useResource } from '@/data/use-resource';
import { PublicPage } from '@/layout/public-page';
import { RetryPage } from '@/layout/retry-page';
import type { ApiError } from '@/lib/api';

type Values = FirstServerAdmin & { password: string; again: string };
type Field = keyof Values;

const FIELDS: ({ id: Field; label: string; hint?: string } & ComponentProps<typeof Input>)[] = [
    { id: 'code', label: 'Setup code', autoComplete: 'off', spellCheck: false, className: 'font-mono', placeholder: 'XXXX-XXXX-...' },
    { id: 'name', label: 'Name', autoComplete: 'name' },
    { id: 'email', label: 'Email', type: 'email', autoComplete: 'username' },
    {
        id: 'password',
        label: 'Password',
        type: 'password',
        autoComplete: 'new-password',
        hint: '15 characters or more: a few words are fine.',
    },
    { id: 'again', label: 'Password again', type: 'password', autoComplete: 'new-password' },
];

const isPassword = (id: Field) => id === 'password' || id === 'again';

export function SetupPage() {
    const setup = useResource('setup', getSetup);
    const methods = useSignInMethods();

    if (setup.state.status === 'loading' || methods.state.status === 'loading') {
        return null;
    }
    if (setup.state.status === 'error') {
        // a local server has no setup
        if (setup.state.error.code === 'conflict') {
            return <Navigate to="/" replace />;
        }
        return <RetryPage title="Set up Flowtinus" message={setup.state.error.message} onRetry={setup.reload} />;
    }
    if (!setup.state.value.open) {
        return (
            <PublicPage title="Already set up">
                <div className="grid gap-4">
                    <p className="text-sm text-muted-foreground">This server has had its first server admin. Ask one of them for access.</p>
                    <Button asChild>
                        <Link to={SIGN_IN_PATH}>Sign in</Link>
                    </Button>
                </div>
            </PublicPage>
        );
    }
    if (methods.state.status === 'error') {
        return <RetryPage title="Set up Flowtinus" message={methods.state.error.message} onRetry={methods.reload} />;
    }
    return <SetupForm methods={methods.state.value} />;
}

function SetupForm({ methods }: { methods: SignInMethods }) {
    const [params] = useSearchParams();
    const [values, setValues] = useState<Values>({ code: '', name: '', email: '', password: '', again: '' });
    const [failure, setFailure] = useState<Pick<ApiError, 'message' | 'fields'> | null>(
        params.has('refused') ? { message: refusalText(params.get('refused')) } : null,
    );
    const [busy, setBusy] = useState(false);
    const errors = failure?.fields ?? {};
    const general = failure && Object.keys(errors).length === 0 ? failure.message : '';

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!methods.password) {
            return;
        }
        const { again, ...admin } = values;
        if (again !== admin.password) {
            setFailure({ message: '', fields: { again: 'The two passwords are not the same.' } });
            return;
        }
        setBusy(true);
        setFailure(null);
        const result = await setUpServer(admin);
        if (result.ok) {
            // a full load: nothing in memory from before the sign-in
            window.location.replace('/');
            return;
        }
        setBusy(false);
        setFailure(result.error);
    };

    return (
        <PublicPage title="Set up Flowtinus">
            <form className="grid gap-4" noValidate onSubmit={event => void submit(event)}>
                <p className="text-sm text-muted-foreground">
                    Make the first server admin. For the code, run <code className="font-mono text-foreground">bun run setup-code</code> on
                    the server.
                </p>
                {FIELDS.filter(({ id }) => methods.password || !isPassword(id)).map(({ id, label, hint, ...input }, index) => {
                    const note = errors[id] ?? hint;
                    return (
                        <div key={id} className="grid gap-2">
                            <Label htmlFor={id}>{label}</Label>
                            <Input
                                id={id}
                                autoFocus={index === 0}
                                value={values[id]}
                                aria-invalid={errors[id] !== undefined}
                                aria-describedby={note ? `${id}-note` : undefined}
                                onChange={event => setValues(current => ({ ...current, [id]: event.target.value }))}
                                {...input}
                            />
                            {note && (
                                <p id={`${id}-note`} className={errors[id] ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'}>
                                    {note}
                                </p>
                            )}
                        </div>
                    );
                })}
                <Refusal text={general} />
                {methods.password && (
                    <Button type="submit" disabled={busy}>
                        {busy ? 'Setting up...' : 'Create the server admin'}
                    </Button>
                )}
                <ProviderButtons
                    providers={methods.providers}
                    start={{ purpose: 'setup', code: values.code, name: values.name, email: values.email }}
                    divided={methods.password}
                    onRefused={setFailure}
                />
            </form>
        </PublicPage>
    );
}
