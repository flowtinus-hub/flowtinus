import { useState, type FormEvent } from 'react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { differentPasswords, NewPasswordFields, NO_PASSWORD, type NewPasswordErrors } from '@/components/new-password-fields';
import { Button } from '@/components/ui/button';
import { changePassword } from '@/data/sessions/sessions-api';
import type { ApiResult } from '@/lib/api';

type Props = { email: string; onChange: (change: Promise<ApiResult<unknown>>) => Promise<ApiResult<unknown>> };

export function ChangePasswordForm({ email, onChange }: Props) {
    const [typed, setTyped] = useState(NO_PASSWORD);
    const [errors, setErrors] = useState<NewPasswordErrors>({});
    const [changed, setChanged] = useState(false);
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        setChanged(false);
        const different = differentPasswords(typed);
        setErrors(different ?? {});
        if (different) {
            return;
        }

        setConfirm({
            title: 'Change your password?',
            description: 'Your other sessions end: each needs the new password to sign in again.',
            confirmLabel: 'Change password',
            busyLabel: 'Changing...',
            destructive: true,
            onConfirm: async () => {
                const result = await onChange(changePassword(typed.password));
                if (result.ok) {
                    setTyped(NO_PASSWORD);
                    setChanged(true);
                } else if (result.error.fields) {
                    setErrors(result.error.fields);
                    return { ok: true, value: null };
                }
                return result;
            },
        });
    };

    return (
        <form className="grid gap-4" noValidate onSubmit={submit}>
            <h3 className="text-sm font-medium">Password</h3>
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <NewPasswordFields
                className="sm:grid-cols-2"
                value={typed}
                errors={errors}
                onChange={change => setTyped(current => ({ ...current, ...change }))}
            />
            <div className="flex items-center gap-3">
                <Button type="submit" variant="outline" disabled={!typed.password}>
                    Change password
                </Button>
                {changed && (
                    <p role="status" className="text-sm text-muted-foreground">
                        Password changed. Your other sessions ended.
                    </p>
                )}
            </div>
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
        </form>
    );
}
