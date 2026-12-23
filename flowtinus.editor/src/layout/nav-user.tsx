import { useState } from 'react';
import { ChevronsUpDown, KeySquare, LogOut, UserRound } from 'lucide-react';
import { Link } from 'react-router';
import { PROFILE_PATH, TOKENS_PATH } from '@/app/paths';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { signOut } from '@/auth/sign-out';
import { hasUnsentEdits, waitForAutosaves } from '@/auth/unsent-edits';
import { ConfirmDialog, type ConfirmTarget } from '@/components/confirm-dialog';
import type { Me } from '@/data/workspaces/workspace';
import { initials } from '@/lib/initials';
import { useHasSignIn } from '@/lib/server-connection';

type CurrentUser = Pick<Me, 'name' | 'email'>;

function UserLine({ user }: { user: CurrentUser }) {
    return (
        <>
            <Avatar className="size-8 shrink-0 rounded-lg">
                <AvatarFallback className="rounded-lg">{initials(user.name)}</AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
                <span className="truncate font-medium">{user.name}</span>
                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
            </div>
        </>
    );
}

/** modal, with no way to close it: an edit made while the sign-out is on its way would be lost */
function SigningOutDialog({ open }: { open: boolean }) {
    return (
        <AlertDialog open={open}>
            <AlertDialogContent onEscapeKeyDown={event => event.preventDefault()}>
                <AlertDialogHeader>
                    <AlertDialogTitle>Signing out...</AlertDialogTitle>
                    <AlertDialogDescription>Your last changes are saved first.</AlertDialogDescription>
                </AlertDialogHeader>
            </AlertDialogContent>
        </AlertDialog>
    );
}

export function NavUser({ user }: { user: CurrentUser }) {
    const { isMobile } = useSidebar();
    const hasSignIn = useHasSignIn();
    const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
    const [signingOut, setSigningOut] = useState(false);
    const send = async () => {
        setSigningOut(true);
        const result = await signOut();
        setSigningOut(result.ok);
        return result;
    };
    const leave = async () => {
        setSigningOut(true);
        await waitForAutosaves();
        const common = { busyLabel: 'Signing out...', onConfirm: send };
        if (hasUnsentEdits()) {
            setSigningOut(false);
            setConfirm({
                ...common,
                title: 'Sign out without saving?',
                description: 'Some of your changes are not saved. Signing out loses them.',
                confirmLabel: 'Sign out',
                destructive: true,
            });
            return;
        }
        const result = await send();
        if (!result.ok) {
            setConfirm({ ...common, title: 'You are still signed in', description: result.error.message, confirmLabel: 'Try again' });
        }
    };

    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton size="lg" tooltip={user.name}>
                            <UserLine user={user} />
                            <ChevronsUpDown className="ml-auto group-data-[collapsible=icon]:hidden" />
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-56" side={isMobile ? 'bottom' : 'right'} align="end">
                        <DropdownMenuLabel className="flex items-center gap-2 font-normal">
                            <UserLine user={user} />
                        </DropdownMenuLabel>
                        {hasSignIn && (
                            <DropdownMenuItem asChild>
                                <Link to={PROFILE_PATH}>
                                    <UserRound /> Profile
                                </Link>
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem asChild>
                            <Link to={TOKENS_PATH}>
                                <KeySquare /> Access tokens
                            </Link>
                        </DropdownMenuItem>
                        {hasSignIn && (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => void leave()}>
                                    <LogOut /> Sign out
                                </DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
                <ConfirmDialog target={confirm} onClose={() => setConfirm(null)} />
                <SigningOutDialog open={signingOut} />
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
