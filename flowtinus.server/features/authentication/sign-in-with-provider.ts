import { recordIdentityEvent, type IdentityAction } from '#features/audit/identity-events';
import { acceptInvitation, recoverAccess } from '#features/users/user-links';
import { staysActive } from '#features/users/user-life';
import type { Database } from '#shared/database/database';
import type { RequestContext } from '#shared/use-cases/use-case-context';
import type { UseCaseError } from '#shared/use-cases/use-case-result';
import { cameThrough, invitedIdentity, newIdentity, userLinkedTo } from './external-identities';
import { SignInRefused, type SignInRefusal } from './identity';
import type { OidcAdapter, OidcProof } from './oidc';
import { setUpServer } from './setup';
import { recordWaits, signIn } from './sign-in';
import { takeAddressAttempt } from './sign-in-attempts';
import { takeStarted, type SignInPurpose } from './started-sign-ins';

type Return = { state: string | null; query: string; browser: string | undefined; before: string | undefined };

/** `purpose` null: no sign-in of this browser is waiting for this return */
export type Finished =
    { purpose: SignInPurpose; refused: null; session: string | null } | { purpose: SignInPurpose | null; refused: SignInRefusal };

export async function finishSignIn(
    db: Database,
    adapter: OidcAdapter,
    { state, query, browser, before }: Return,
    request: RequestContext,
): Promise<Finished> {
    const { method } = adapter;
    const started = state && browser ? await takeStarted(db, { method, browser, state }, request.now) : null;
    if (!started) {
        return { purpose: null, refused: 'expired' };
    }

    const { purpose, checks } = started;
    try {
        const proof = await adapter.prove({ query, checks, now: request.now });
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
    purpose: SignInPurpose,
    proof: OidcProof,
    { provider }: OidcAdapter,
    before: string | undefined,
    request: RequestContext,
): Promise<string | null> {
    const session = { method: provider.id, authenticatedAt: proof.authenticatedAt };
    if (purpose.kind === 'sign-in') {
        return signInAsLinked(db, proof, session, before, request);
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

async function signInAsLinked(
    db: Database,
    { who }: OidcProof,
    session: { method: string; authenticatedAt?: Date },
    before: string | undefined,
    request: RequestContext,
): Promise<string> {
    return db.transaction(async tx => {
        const userId = await userLinkedTo(tx, who);
        if (!userId) {
            throw new SignInRefused('unknown-user');
        }
        // read again once the user's row is locked: the link may have gone while it waited
        if (!(await staysActive(tx, userId)) || (await userLinkedTo(tx, who)) !== userId) {
            throw new SignInRefused('unknown-user', { userId });
        }
        await cameThrough(tx, who, session.method);
        return signIn(tx, { userId, ...session }, before, request);
    });
}

const ACTION: Record<SignInPurpose['kind'], IdentityAction> = {
    'sign-in': 'sign-in',
    invitation: 'invitation-accepted',
    recovery: 'recovery-used',
    setup: 'setup',
};

const RECORDED_BY_SETUP = new Set<SignInRefusal>(['code-void', 'email-taken', 'setup-over']);

/** the refusals count for the address, and past the limit are not recorded: anyone can start a sign-in and make it fail */
async function recordRefusal(db: Database, { kind }: SignInPurpose, method: string, refusal: SignInRefused, request: RequestContext) {
    const { client, now } = request;
    const attempt = await takeAddressAttempt(db, client.address, now);
    if (attempt.allowed && !RECORDED_BY_SETUP.has(refusal.reason)) {
        const { userId, details } = refusal.about;
        await recordIdentityEvent(db, {
            action: ACTION[kind],
            result: 'failure',
            actor: 'unknown',
            target: userId ? { type: 'user', id: userId } : undefined,
            details: { method, refused: refusal.reason, ...details },
            client,
            at: now,
        });
    }
    await recordWaits(db, null, attempt.starts, request);
}
