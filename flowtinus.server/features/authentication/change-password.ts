import { recordIdentityEvent } from '#features/audit/identity-events';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import type { UseCaseResult } from '#shared/use-cases/use-case-result';
import { setPassword } from './password';
import { endSessions, type SessionIdentity } from './session';

/** null: the session ended meanwhile, by a change made from another one for instance */
export async function changePassword(
    db: Database,
    { userId, sessionId }: SessionIdentity,
    password: string,
    request: RequestContext,
): Promise<UseCaseResult<{ userId: string }> | null> {
    return db.transaction(async tx => {
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
        if ((await tx.query('SELECT 1 FROM sessions WHERE id = $1', [sessionId])).length === 0) {
            return null;
        }

        const changed = await setPassword(tx, userId, password);
        if (changed.ok) {
            const { client, now } = request;
            await recordIdentityEvent(tx, {
                action: 'password-changed',
                actor: { userId },
                target: { type: 'user', id: userId },
                client,
                at: now,
            });
            await endSessions(tx, userId, { except: sessionId }, request);
        }
        return changed;
    });
}
