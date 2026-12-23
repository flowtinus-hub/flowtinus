import { useRef, useState } from 'react';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { UserAvatar } from '@/components/user-avatar';
import { removePhoto, setPhoto } from '@/data/profile/profile-api';
import { PHOTO_TYPES, shrinkPhoto } from '@/data/profile/shrink-photo';
import type { Me } from '@/data/workspaces/workspace';
import type { ApiResult } from '@/lib/api';

export function PhotoField({ user, onChanged }: { user: Me; onChanged: () => Promise<void> }) {
    const input = useRef<HTMLInputElement>(null);
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const change = async (request: Promise<ApiResult<unknown>>) => {
        const result = await request;
        if (result.ok) {
            await onChanged();
        }
        return result;
    };

    const choose = async (file: File) => {
        setError('');
        setBusy(true);
        const photo = await shrinkPhoto(file);
        if (!photo) {
            setError('This file cannot be read as an image. Use a PNG, JPEG or WebP.');
        } else if (user.photoVersion) {
            setConfirm({
                title: 'Replace your photo?',
                description: 'The one you have now is not kept.',
                confirmLabel: 'Replace photo',
                busyLabel: 'Replacing...',
                destructive: true,
                onConfirm: () => change(setPhoto(photo)),
            });
        } else {
            const result = await change(setPhoto(photo));
            setError(result.ok ? '' : result.error.message);
        }
        setBusy(false);
    };

    const remove = () => {
        setError('');
        setConfirm({
            title: 'Remove your photo?',
            description: 'Your initials show in its place.',
            confirmLabel: 'Remove photo',
            busyLabel: 'Removing...',
            destructive: true,
            onConfirm: () => change(removePhoto()),
        });
    };

    return (
        <div className="flex flex-wrap items-center gap-4">
            <UserAvatar user={user} className="size-16" />
            <div className="grid gap-2">
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
                        {user.photoVersion ? 'Change photo' : 'Add a photo'}
                    </Button>
                    {user.photoVersion && (
                        <Button variant="ghost" size="sm" disabled={busy} onClick={remove}>
                            Remove photo
                        </Button>
                    )}
                </div>
                <p className="text-xs text-muted-foreground">PNG, JPEG or WebP. The middle of the image is used.</p>
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}
            </div>
            <input
                ref={input}
                type="file"
                hidden
                aria-label="Photo"
                accept={PHOTO_TYPES.join(',')}
                onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) {
                        void choose(file);
                    }
                }}
            />
            <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
        </div>
    );
}
