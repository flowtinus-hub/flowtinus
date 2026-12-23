import type { Database } from '#shared/database/database';

export async function isServerAdmin(db: Database, userId: string): Promise<boolean> {
    // compared as text: a userId that is no uuid is nobody's, not an error
    const rows = await db.query('SELECT 1 FROM users WHERE id::text = $1 AND is_admin', [userId]);
    return rows.length > 0;
}
