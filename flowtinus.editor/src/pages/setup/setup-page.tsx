import { useState, type ComponentProps, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { SIGN_IN_PATH } from '@/app/paths';
import { differentPasswords, NewPasswordFields, NO_PASSWORD } from '@/components/new-password-fields';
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
import { loadAfresh } from '@/lib/load-afresh';

type Field = keyof FirstServerAdmin;

const FIELDS: ({ id: Field; label: string } & ComponentProps<typeof Input>)[] = [
    { id: 'code', label: 'Setup code', autoComplete: 'off', spellCheck: false, className: 'font-mono', placeholder: 'XXXX-XXXX-...' },
    { id: 'name', label: 'Name', autoComplete: 'name' },
    { id: 'email', label: 'Email', type: 'email', autoComplete: 'username' },
];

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
    const [values, setValues] = useState({ code: '', name: '', email: '', ...NO_PASSWORD });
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
        const different = differentPasswords(values);
        if (different) {
            setFailure({ message: '', fields: different });
            return;
        }
        const { again: _again, ...admin } = values;
        setBusy(true);
        setFailure(null);
        const result = await setUpServer(admin);
        if (result.ok) {
            loadAfresh('/');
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
                {FIELDS.map(({ id, label, ...input }, index) => (
                    <div key={id} className="grid gap-2">
                        <Label htmlFor={id}>{label}</Label>
                        <Input
                            id={id}
                            autoFocus={index === 0}
                            value={values[id]}
                            aria-invalid={errors[id] !== undefined}
                            aria-describedby={errors[id] ? `${id}-error` : undefined}
                            onChange={event => setValues(current => ({ ...current, [id]: event.target.value }))}
                            {...input}
                        />
                        {errors[id] && (
                            <p id={`${id}-error`} className="text-sm text-destructive">
                                {errors[id]}
                            </p>
                        )}
                    </div>
                ))}
                {methods.password && (
                    <NewPasswordFields
                        value={values}
                        errors={errors}
                        onChange={change => setValues(current => ({ ...current, ...change }))}
                    />
                )}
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
