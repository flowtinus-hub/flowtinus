import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export type NewPassword = { password: string; again: string };

export const NO_PASSWORD: NewPassword = { password: '', again: '' };

export type NewPasswordErrors = Partial<NewPassword>;

export const differentPasswords = ({ password, again }: NewPassword): NewPasswordErrors | null =>
    password === again ? null : { again: 'The two passwords are not the same.' };

const HINT = '15 characters or more: a few words are fine.';

type Props = {
    value: NewPassword;
    errors?: NewPasswordErrors;
    className?: string;
    onChange: (change: Partial<NewPassword>) => void;
};

export function NewPasswordFields({ value, errors = {}, className, onChange }: Props) {
    return (
        <div className={cn('grid items-start gap-4', className)}>
            <PasswordField
                id="new-password"
                label="New password"
                value={value.password}
                error={errors.password}
                hint={HINT}
                onChange={password => onChange({ password })}
            />
            <PasswordField
                id="new-password-again"
                label="New password again"
                value={value.again}
                error={errors.again}
                onChange={again => onChange({ again })}
            />
        </div>
    );
}

type FieldProps = { id: string; label: string; value: string; error?: string; hint?: string; onChange: (value: string) => void };

function PasswordField({ id, label, value, error, hint, onChange }: FieldProps) {
    const note = error ?? hint;
    return (
        <div className="grid gap-2">
            <Label htmlFor={id}>{label}</Label>
            <Input
                id={id}
                type="password"
                autoComplete="new-password"
                value={value}
                aria-invalid={Boolean(error)}
                aria-describedby={note ? `${id}-note` : undefined}
                onChange={event => onChange(event.target.value)}
            />
            {note && (
                <p id={`${id}-note`} className={error ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'}>
                    {note}
                </p>
            )}
        </div>
    );
}
