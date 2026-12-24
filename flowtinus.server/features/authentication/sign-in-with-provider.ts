import { recordIdentityEvent, type IdentityAction } from '#features/audit/identity-events';
import { acceptInvitation, recoverAccess } from '#features/users/user-links';
import { staysActive } from '#features/users/user-life';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import type { Database } from '#shared/database/database';
import type { SessionConfig } from '#shared/config/session-limits';
import { transactionAgainIfBeaten } from '#shared/database/unique-violation';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import type { UseCaseError } from '#shared/use-cases/use-case-result';
import { BY_EMERGENCY, recoverInEmergency } from './emergency-recovery';
import { findEmergencySession } from './emergency-session';
import { userOfNewIdentity } from './first-sign-in';
import { linkFromSession, reauthenticateWithProvider } from './from-session';
import { cameThrough, invitedIdentity, newIdentity, userLinkedTo } from './external-identities';
import { SignInRefused, type ExternalIdentity, type SignInRefusal } from './identity';
import type { OidcAdapter, OidcProof } from './oidc';
import { setUpServer } from './setup';
import { recordWaits, signIn } from './sign-in';
import { takeAddressAttempt } from './sign-in-attempts';
import { findSession } from './session';
import { isFromSession, takeStarted, type FromEmergency, type FromSession, type SignInPurpose } from './started-sign-ins';

type Return = { state: string | null; query: string; browser: string | undefined; before: string | undefined };

/** `purpose` null: no sign-in of this browser is waiting for this return */
export type Finished =
    { purpose: SignInPurpose; refused: null; session: string | null } | { purpose: SignInPurpose | null; refused: SignInRefusal };

export async function finishSignIn(
    db: Database,
    adapter: OidcAdapter,
    { state, query, browser, before }: Return,
    sessions: SessionConfig,
    request: RequestContext,
): Promise<Finished> {
    const { method } = adapter;
    const started = state && browser ? await takeStarted(db, { method, browser, state }, request.now) : null;
    if (!started) {
        return { purpose: null, refused: 'expired' };
    }

    const { purpose, checks } = started;
    try {
        const proof = await adapter.prove({ query, checks });
        if (isFromSession(purpose)) {
            const session = before ? await findSession(db, before, sessions) : null;
            if (session?.sessionId !== purpose.sessionId) {
                throw new SignInRefused('session-changed', { userId: purpose.userId });
            }
            const finish = purpose.kind === 'link' ? linkFromSession : reauthenticateWithProvider;
            await finish(db, purpose, proof, method, request);
            return { purpose, refused: null, session: null };
        }
        if (purpose.kind === 'emergency') {
            const session = before ? await findEmergencySession(db, before, request.now) : null;
            const recovered =
                session?.sessionId === purpose.sessionId
                    ? await recoverInEmergency(db, session, newIdentity(proof, adapter.provider, request), request)
                    : null;
            if (!recovered?.ok) {
                throw new SignInRefused('session-changed');
            }
            return { purpose, refused: null, session: null };
        }
        return { purpose, refused: null, session: await serve(db, purpose, proof, adapter, before, request) };
    } catch (error) {
        if (!(error instanceof SignInRefused)) {
            throw error;
        }
        await recordRefusal(db, purpose, method, error, request);
        return { purpose, refused: error.reason };
    }
}

/** the value of the session it opens, if any; a refusal is thrown */
async function serve(
    db: Database,
    purpose: Exclude<SignInPurpose, FromSession | FromEmergency>,
    proof: OidcProof,
    { provider }: OidcAdapter,
    before: string | undefined,
    request: RequestContext,
): Promise<string | null> {
    const session = { method: provider.id, authenticatedAt: proof.authenticatedAt };
    if (purpose.kind === 'sign-in') {
        return signInWithIdentity(db, proof, provider, before, request);
    }
    if (purpose.kind === 'setup') {
        const made = await setUpServer(db, { ...purpose, signIn: newIdentity(proof, provider, request) }, request);
        return made.ok ? signIn(db, { ...made.value, ...session }, before, request) : refuseSetup(made.error);
    }
    if (purpose.kind === 'invitation') {
        const accepted = await acceptInvitation(db, purpose.linkHash, invitedIdentity(proof, provider, request), before, request);
        if (!accepted.ok) {
            throw new SignInRefused('link-void');
        }
        return accepted.value.value;
    }
    const recovered = await recoverAccess(db, purpose.linkHash, newIdentity(proof, provider, request), request);
    if (!recovered.ok) {
        throw new SignInRefused('link-void');
    }
    return null;
}

function refuseSetup({ fields = {} }: UseCaseError): never {
    throw new SignInRefused('code' in fields ? 'code-void' : 'email' in fields ? 'email-taken' : 'setup-over');
}

async function signInWithIdentity(
    db: Database,
    proof: OidcProof,
    provider: OidcProvider,
    before: string | undefined,
    request: RequestContext,
): Promise<string> {
    return transactionAgainIfBeaten(db, async tx => {
        const userId = (await activeUserLinkedTo(tx, proof.who, provider.id)) ?? (await userOfNewIdentity(tx, proof, provider, request));
        return signIn(tx, { userId, method: provider.id, authenticatedAt: proof.authenticatedAt }, before, request);
    });
}

async function activeUserLinkedTo(tx: Database, who: ExternalIdentity, method: string): Promise<string | null> {
    const userId = await userLinkedTo(tx, who);
    if (!userId) {
        return null;
    }
    // read again once the user's row is locked: the link may have gone while it waited
    if (!(await staysActive(tx, userId)) || (await userLinkedTo(tx, who)) !== userId) {
        throw new SignInRefused('unknown-user', { userId });
    }
    await cameThrough(tx, who, method);
    return userId;
}

const ACTION: Record<Exclude<SignInPurpose['kind'], 'reauthentication'>, IdentityAction> = {
    link: 'identity-linked',
    'sign-in': 'sign-in',
    invitation: 'invitation-accepted',
    recovery: 'recovery-used',
    setup: 'setup',
    emergency: 'recovery-used',
};

const RECORDED_BY_SETUP = new Set<SignInRefusal>(['code-void', 'email-taken', 'setup-over']);

/** the refusals count for the address, and past the limit are not recorded: anyone can start a sign-in and make it fail */
async function recordRefusal(db: Database, purpose: SignInPurpose, method: string, refusal: SignInRefused, request: RequestContext) {
    const { client, now } = request;
    const attempt = await takeAddressAttempt(db, client.address, now);
    // as with a wrong password, a reauthentication refused is no event: the session goes on as it was
    if (attempt.allowed && purpose.kind !== 'reauthentication' && !RECORDED_BY_SETUP.has(refusal.reason)) {
        const own = purpose.kind === 'link' || purpose.kind === 'emergency' ? purpose.userId : undefined;
        const { details, userId = own } = refusal.about;
        await recordIdentityEvent(db, {
            action: ACTION[purpose.kind],
            result: 'failure',
            actor: own ? { userId: own } : 'unknown',
            target: userId ? { type: 'user', id: userId } : undefined,
            details: { method, refused: refusal.reason, ...(purpose.kind === 'emergency' && BY_EMERGENCY), ...details },
            client,
            at: now,
        });
    }
    await recordWaits(db, null, attempt.starts, request);
}
