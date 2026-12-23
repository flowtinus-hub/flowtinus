import { useState, type ComponentProps, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { SIGN_IN_PATH } from '@/app/paths';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getSetup, setUpServer, type FirstServerAdmin } from '@/data/setup-api';
import { useResource } from '@/data/use-resource';
import { PublicPage } from '@/layout/public-page';
import type { ApiError } from '@/lib/api';

type Values = FirstServerAdmin & { again: string };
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

export function SetupPage() {
    const setup = useResource('setup', getSetup);

    if (setup.state.status === 'loading') {
        return null;
    }
    if (setup.state.status === 'error') {
        // a local server has no setup
        if (setup.state.error.code === 'conflict') {
            return <Navigate to="/" replace />;
        }
        return (
            <PublicPage title="Set up Flowtinus">
                <div className="grid gap-4">
                    <p className="text-sm text-muted-foreground">{setup.state.error.message}</p>
                    <Button variant="outline" onClick={() => void setup.reload()}>
                        Try again
                    </Button>
                </div>
            </PublicPage>
        );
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
    return <SetupForm />;
}

function SetupForm() {
    const [values, setValues] = useState<Values>({ code: '', name: '', email: '', password: '', again: '' });
    const [failure, setFailure] = useState<Pick<ApiError, 'message' | 'fields'> | null>(null);
    const [busy, setBusy] = useState(false);
    const errors = failure?.fields ?? {};
    const general = failure && Object.keys(errors).length === 0 ? failure.message : '';

    const submit = async (event: FormEvent) => {
        event.preventDefault();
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
                {FIELDS.map(({ id, label, hint, ...input }, index) => {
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
                {general && (
                    <p className="text-sm text-destructive" role="alert">
                        {general}
                    </p>
                )}
                <Button type="submit" disabled={busy}>
                    {busy ? 'Setting up...' : 'Create the server admin'}
                </Button>
            </form>
        </PublicPage>
    );
}
