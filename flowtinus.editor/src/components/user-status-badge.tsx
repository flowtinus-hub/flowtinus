import { STATUS_LABEL, type UserStatus } from '@/data/users/user';
import { cn } from '@/lib/utils';

const COLOR: Record<UserStatus, string> = {
    invited: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    active: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
    deactivated: 'bg-muted text-muted-foreground',
};

export function UserStatusBadge({ status }: { status: UserStatus }) {
    return (
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', COLOR[status])}>
            {STATUS_LABEL[status]}
        </span>
    );
}
