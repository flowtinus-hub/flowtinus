import { useState, type FormEvent } from 'react';
import { TriangleAlert } from 'lucide-react';
import { INVITE_PATH, oneTimeLink, RECOVER_PATH } from '@/app/paths';
import { CopyButton } from '@/components/copy-button';
import { Refusal } from '@/components/refusal';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FILTER_SELECT } from '@/components/filter-toolbar';
import type { SignInProvider } from '@/data/sessions/sign-in-methods';
import type { NewLink, ProviderEmail, ServerUser } from '@/data/users/user';
import type { LinkKind } from '@/data/users/users-api';
import type { ApiError, ApiResult } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

export type ShownLink = { kind: LinkKind; name: string; link: NewLink };

const LINK: Record<LinkKind, { title: string; path: string; use: string }> = {
    invitation: { title: 'Invitation link', path: INVITE_PATH, use: 'join the server' },
    recovery: { title: 'Access recovery link', path: RECOVER_PATH, use: 'get back in' },
};

/** closed only by its own buttons: the link is shown this once */
export function LinkDialog({ shown, onClose }: { shown: ShownLink | null; onClose: () => void }) {
    return (
        <Dialog open={shown !== null} onOpenChange={open => !open && onClose()}>
            <DialogContent
                className="sm:max-w-md"
                showCloseButton={false}
                onEscapeKeyDown={event => event.preventDefault()}
                onInteractOutside={event => event.preventDefault()}
            >
                {shown && <LinkShown {...shown} onClose={onClose} />}
            </DialogContent>
        </Dialog>
    );
}

function LinkShown({ kind, name, link, onClose }: ShownLink & { onClose: () => void }) {
    const { title, path, use } = LINK[kind];
    const url = oneTimeLink(path, link.token);
    return (
        <div className="grid min-w-0 gap-4">
            <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription>
                    Send it to {name}, who opens it to {use}. It works once, until {formatDateTime(new Date(link.expiresAt))}.
                </DialogDescription>
            </DialogHeader>
            <div className="flex min-w-0 items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/5 px-2 py-1">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{url}</span>
                <CopyButton text={url} label="Copy the link" />
            </div>
            <p role="alert" className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                <TriangleAlert className="size-3.5 shrink-0" /> Copy it now: it will not be shown again. Whoever has it enters as {name}.
            </p>
            <DialogFooter>
                <Button onClick={onClose}>Done</Button>
            </DialogFooter>
        </div>
    );
}

export type PersonForm = {
    title: string;
    description: string;
    submit: string;
    busy: string;
    /** whose email it changes; none: a new person */
    user?: ServerUser;
    onSubmit: (person: { name: string; email: string }) => Promise<ApiResult<unknown>>;
};

export function PersonDialog({ form, onClose }: { form: PersonForm | null; onClose: () => void }) {
    return (
        <Dialog open={form !== null} onOpenChange={open => !open && onClose()}>
            <DialogContent className="sm:max-w-md">{form && <PersonFields form={form} onClose={onClose} />}</DialogContent>
        </Dialog>
    );
}

function PersonFields({ form, onClose }: { form: PersonForm; onClose: () => void }) {
    const [name, setName] = useState('');
    const [email, setEmail] = useState(form.user?.email ?? '');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [failure, setFailure] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const result = await form.onSubmit({ name, email });
        setBusy(false);
        if (result.ok) {
            onClose();
            return;
        }
        setErrors(result.error.fields ?? {});
        setFailure(result.error.fields ? '' : result.error.message);
    };

    return (
        <form className="grid gap-4" noValidate onSubmit={event => void submit(event)}>
            <DialogHeader>
                <DialogTitle>{form.title}</DialogTitle>
                <DialogDescription>{form.description}</DialogDescription>
            </DialogHeader>
            {!form.user && <TextField id="person-name" label="Name" value={name} error={errors.name} onChange={setName} />}
            <TextField id="person-email" label="Email" type="email" value={email} error={errors.email} onChange={setEmail} />
            {failure && (
                <p className="text-sm text-destructive" role="alert">
                    {failure}
                </p>
            )}
            <DialogFooter>
                <DialogClose asChild>
                    <Button type="button" variant="outline">
                        Cancel
                    </Button>
                </DialogClose>
                <Button type="submit" disabled={busy}>
                    {busy ? form.busy : form.submit}
                </Button>
            </DialogFooter>
        </form>
    );
}

type ProviderEmailProps = {
    user: ServerUser | null;
    providers: SignInProvider[];
    onSubmit: (user: ServerUser, there: ProviderEmail) => Promise<ApiResult<unknown>>;
    onClose: () => void;
};

export function ProviderEmailDialog({ user, ...props }: ProviderEmailProps) {
    return (
        <Dialog open={user !== null} onOpenChange={open => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">{user && <ProviderEmailFields user={user} {...props} />}</DialogContent>
        </Dialog>
    );
}

function ProviderEmailFields({ user, providers, onSubmit, onClose }: ProviderEmailProps & { user: ServerUser }) {
    const [there, setThere] = useState<ProviderEmail>(user.providerEmail ?? { method: providers[0]?.id ?? '', email: '' });
    const [failure, setFailure] = useState<ApiError | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const result = await onSubmit(user, there);
        setBusy(false);
        if (result.ok) {
            onClose();
        } else {
            setFailure(result.error);
        }
    };

    return (
        <form className="grid gap-4" noValidate onSubmit={event => void submit(event)}>
            <DialogHeader>
                <DialogTitle>Email at a provider</DialogTitle>
                <DialogDescription>
                    When {user.name} has another email at the provider than {user.email}, which stays theirs here. The invitation link made
                    before stops working, and you get a new one to send.
                </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
                <Label htmlFor="provider">Provider</Label>
                <select
                    id="provider"
                    className={FILTER_SELECT}
                    value={there.method}
                    onChange={event => setThere(current => ({ ...current, method: event.target.value }))}
                >
                    {providers.map(({ id, name }) => (
                        <option key={id} value={id}>
                            {name}
                        </option>
                    ))}
                </select>
                {failure?.fields?.method && <p className="text-sm text-destructive">{failure.fields.method}</p>}
            </div>
            <TextField
                id="provider-email"
                label="Email there"
                type="email"
                value={there.email}
                error={failure?.fields?.email}
                onChange={email => setThere(current => ({ ...current, email }))}
            />
            <Refusal text={failure && !failure.fields ? failure.message : ''} />
            <DialogFooter>
                <DialogClose asChild>
                    <Button type="button" variant="outline">
                        Cancel
                    </Button>
                </DialogClose>
                <Button type="submit" disabled={busy}>
                    {busy ? 'Saving...' : 'Save'}
                </Button>
            </DialogFooter>
        </form>
    );
}

type FieldProps = { id: string; label: string; type?: string; value: string; error?: string; onChange: (value: string) => void };

function TextField({ id, label, type, value, error, onChange }: FieldProps) {
    return (
        <div className="grid gap-2">
            <Label htmlFor={id}>{label}</Label>
            <Input
                id={id}
                type={type}
                autoComplete="off"
                value={value}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={event => onChange(event.target.value)}
            />
            {error && (
                <p id={`${id}-error`} className="text-sm text-destructive">
                    {error}
                </p>
            )}
        </div>
    );
}
