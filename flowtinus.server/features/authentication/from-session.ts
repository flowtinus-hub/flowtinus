import { staysActive } from '#features/users/user-life';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import { linkIdentity, userLinkedTo } from './external-identities';
import { SignInRefused } from './identity';
import type { OidcProof } from './oidc';
import { isRecent, markAuthenticated } from './session';
import type { FromSession } from './started-sign-ins';

/** as much as the ID token's own dates may be off (openid-client's tolerance): a clock further apart proves nothing */
const CLOCKS_APART_MS = 30_000;

export async function linkFromSession(
    db: Database,
    { userId, sessionId }: FromSession,
    { who }: OidcProof,
    method: string,
    request: RequestContext,
): Promise<void> {
    await db.transaction(async tx => {
        const active = await staysActive(tx, userId);
        const [session] = await tx.query<{ at: Date | null }>('SELECT authenticated_at AS at FROM sessions WHERE id = $1 FOR SHARE', [
            sessionId,
        ]);
        if (!active || !session) {
            throw new SignInRefused('session-changed');
        }
        if (!isRecent(session.at && new Date(session.at), request.now)) {
            throw new SignInRefused('not-recent');
        }
        await linkIdentity(tx, { who, method, userId }, request);
    });
}

export async function reauthenticateWithProvider(
    db: Database,
    { userId, sessionId, startedAt }: FromSession,
    { who, authenticatedAt }: OidcProof,
    _method: string,
    { now }: RequestContext,
): Promise<void> {
    await db.transaction(async tx => {
        const active = await staysActive(tx, userId);
        if ((await userLinkedTo(tx, who)) !== userId) {
            throw new SignInRefused('another-identity');
        }
        if (!authenticatedAt) {
            throw new SignInRefused('authentication-time-missing');
        }
        const at = authenticatedAt.getTime();
        if (at < Date.parse(startedAt) - CLOCKS_APART_MS || at > now.getTime() + CLOCKS_APART_MS) {
            throw new SignInRefused('authentication-not-new');
        }
        if (!active || !(await markAuthenticated(tx, sessionId, authenticatedAt, now))) {
            throw new SignInRefused('session-changed');
        }
    });
}
