import { cn } from 'cn';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { photoUrl } from '@/data/profile/profile-api';
import type { Me } from '@/data/workspaces/workspace';
import { initials } from '@/lib/initials';

type Props = { user: Pick<Me, 'id' | 'name' | 'photoVersion'>; className?: string };

export function UserAvatar({ user, className }: Props) {
    return (
        <Avatar className={cn('rounded-lg after:rounded-lg', className)}>
            {user.photoVersion && <AvatarImage className="rounded-lg" src={photoUrl(user.id, user.photoVersion)} alt="" />}
            <AvatarFallback className="rounded-lg">{initials(user.name)}</AvatarFallback>
        </Avatar>
    );
}
