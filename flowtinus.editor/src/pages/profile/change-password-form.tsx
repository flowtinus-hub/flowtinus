import { useState, type FormEvent } from 'react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { changePassword } from '@/data/sessions/sessions-api';
import type { ApiResult } from '@/lib/api';

type Props = { email: string; onChange: (change: Promise<ApiResult<unknown>>) => Promise<ApiResult<unknown>> };

export function ChangePasswordForm({ email, onChange }: Props) {
    const [password, setPassword] = useState('');
    const [repeated, setRepeated] = useState('');
    const [errors, setErrors] = useState<{ password?: string; repeated?: string }>({});
    const [changed, setChanged] = useState(false);
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        setChanged(false);
        setErrors(password === repeated ? {} : { repeated: 'The two passwords differ.' });
        if (password !== repeated) {
            return;
        }

        setConfirm({
            title: 'Change your password?',
            description: 'Your other sessions end: each needs the new password to sign in again.',
            confirmLabel: 'Change password',
            busyLabel: 'Changing...',
            destructive: true,
            onConfirm: async () => {
                const result = await onChange(changePassword(password));
                if (result.ok) {
                    setPassword('');
                    setRepeated('');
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
            <div className="grid items-start gap-4 sm:grid-cols-2">
                <PasswordField id="new-password" label="New password" value={password} error={errors.password} onChange={setPassword} />
                <PasswordField
                    id="repeated-password"
                    label="Repeat the new password"
                    value={repeated}
                    error={errors.repeated}
                    onChange={setRepeated}
                />
            </div>
            <div className="flex items-center gap-3">
                <Button type="submit" variant="outline" disabled={!password}>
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
