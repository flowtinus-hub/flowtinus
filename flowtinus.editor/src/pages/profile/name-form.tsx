import { useEffect, useState, type FormEvent } from 'react';
import { watchUnsentEdits } from '@/auth/unsent-edits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { rename } from '@/data/profile/profile-api';

export function NameForm({ name, onChanged }: { name: string; onChanged: () => Promise<void> }) {
    const [value, setValue] = useState(name);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [saved, setSaved] = useState(false);
    const changed = !saved && value.trim() !== name;

    useEffect(() => watchUnsentEdits(() => changed, 'manual'), [changed]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setSaved(false);
        setBusy(true);
        const result = await rename(value);
        setSaved(result.ok);
        if (result.ok) {
            setValue(result.value.name);
            await onChanged();
        }
        setBusy(false);
        setError(result.ok ? '' : (result.error.fields?.name ?? result.error.message));
    };

    return (
        <form className="grid gap-2" noValidate onSubmit={event => void submit(event)}>
            <Label htmlFor="profile-name">Name</Label>
            <div className="flex gap-2">
                <Input
                    id="profile-name"
                    className="max-w-sm"
                    autoComplete="name"
                    maxLength={100}
                    value={value}
                    disabled={busy}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'profile-name-error' : 'profile-name-help'}
                    onChange={event => {
                        setValue(event.target.value);
                        setSaved(false);
                    }}
                />
                <Button type="submit" variant="outline" disabled={busy || !value.trim() || !changed}>
                    {busy ? 'Saving...' : 'Save name'}
                </Button>
            </div>
            {error && (
                <p id="profile-name-error" role="alert" className="text-sm text-destructive">
                    {error}
                </p>
            )}
            <p id="profile-name-help" className="text-xs text-muted-foreground">
                Others see it, and it is the author of your next commits.
            </p>
            {saved && (
                <p role="status" className="text-sm text-muted-foreground">
                    Name changed.
                </p>
            )}
        </form>
    );
}
