export type UserSession = {
    id: string;
    current: boolean;
    method: string;
    userAgent: string | null;
    createdAt: Date;
    lastUsedAt: Date;
};

export const methodName = (method: string) => (method === 'password' ? 'Password' : method);
