export type UserStatus = 'invited' | 'active' | 'deactivated';

export const STATUS_LABEL: Record<UserStatus, string> = { invited: 'Invited', active: 'Active', deactivated: 'Deactivated' };

export type ServerUser = {
    id: string;
    name: string;
    email: string;
    handle: string;
    status: UserStatus;
    isAdmin: boolean;
    /** false: never signed in */
    everActive: boolean;
    /** null: no link to accept */
    invitationExpiresAt: Date | null;
};

export type UserPage = { items: ServerUser[]; total: number; page: number; pageSize: number };

export type UserFilter = { search: string; status: string; page: number };

/** its token is answered once */
export type NewLink = { token: string; expiresAt: string };
