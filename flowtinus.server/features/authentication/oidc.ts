import { allowInsecureRequests, authorizationCodeGrant, AuthorizationResponseError, buildAuthorizationUrl, calculatePKCECodeChallenge, ClientError, ClientSecretBasic, ClientSecretPost, discovery, enableNonRepudiationChecks, fetchUserInfo, None, randomNonce, randomPKCECodeVerifier, randomState, ResponseBodyError, type ClientAuth, type Configuration } from 'openid-client';
import { z } from 'zod';
import type { OidcProvider } from '#shared/config/sign-in-methods';
import type { Logger } from '#shared/logging/logger';
import { SignInRefused, type ExternalIdentity, type IdentityProof, type SignInAdapter, type SignInRefusal } from './identity';

const TIMEOUT_S = 10;
const METADATA_MS = 60 * 60 * 1000;

export const returnPath = (method: string) => `/auth/oidc/${method}/return`;

/** what the return must match */
export type OidcChecks = { state: string; nonce: string; codeVerifier: string };

export type OidcAnswer = { query: string; checks: OidcChecks };

export type OidcProof = IdentityProof & { who: ExternalIdentity };

function clientAuth(secret: string | undefined): ClientAuth {
    if (secret === undefined) {
        return None();
    }
    const [post, basic] = [ClientSecretPost(secret), ClientSecretBasic(secret)];
    return (server, ...request) =>
        (server.token_endpoint_auth_methods_supported?.includes('client_secret_post') ? post : basic)(server, ...request);
}

const NO_ANSWER = new Set(['OAUTH_TIMEOUT', 'OAUTH_ABORT', 'OAUTH_RESPONSE_IS_NOT_CONFORM', 'OAUTH_RESPONSE_IS_NOT_JSON']);

/** the messages and causes of these errors carry the code, the tokens and the claims: only the error's code may be logged */
function failureOf(error: unknown): { reason: SignInRefusal; code: string } {
    const named = (code: unknown) => (typeof code === 'string' && /^\w{1,60}$/.test(code) ? code : 'unknown');
    if (error instanceof AuthorizationResponseError) {
        return { reason: error.error === 'access_denied' ? 'cancelled' : 'failed', code: named(error.error) };
    }
    if (error instanceof ResponseBodyError) {
        return { reason: 'failed', code: named(error.error) };
    }
    if (error instanceof ClientError && error.code) {
        return { reason: NO_ANSWER.has(error.code) ? 'unavailable' : 'failed', code: named(error.code) };
    }
    const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
    return { reason: 'unavailable', code: named(code ?? cause?.code) };
}

const Email = z
    .string()
    .trim()
    .regex(/^[^\0]{1,320}$/);

const Subject = z.string().regex(/^[^\0]+$/);

/** some providers say it as a text; anything else said is no proof */
const isTrue = (claim: unknown) => claim === true || claim === 'true';

export class OidcAdapter implements SignInAdapter<OidcAnswer> {
    readonly method: string;
    readonly #returnAddress: URL;
    #known: { configuration: Promise<Configuration>; until: number } | null = null;

    constructor(
        readonly provider: OidcProvider,
        editorUrl: string,
        private readonly logger?: Logger,
    ) {
        this.method = provider.id;
        this.#returnAddress = new URL(`/api${returnPath(provider.id)}`, editorUrl);
    }

    /** `again`: the provider is asked not to go on with the session it has. Only the proof says whether it did */
    async start({ again = false, statePrefix = '' } = {}): Promise<{ url: string; checks: OidcChecks }> {
        return this.#asking('start', async configuration => {
            const checks = { state: `${statePrefix}${randomState()}`, nonce: randomNonce(), codeVerifier: randomPKCECodeVerifier() };
            const url = buildAuthorizationUrl(configuration, {
                redirect_uri: this.#returnAddress.href,
                scope: 'openid email profile',
                state: checks.state,
                nonce: checks.nonce,
                code_challenge: await calculatePKCECodeChallenge(checks.codeVerifier),
                code_challenge_method: 'S256',
                ...(again ? { prompt: 'login', max_age: '0' } : {}),
            });
            return { url: url.href, checks };
        });
    }

    async prove({ query, checks }: OidcAnswer): Promise<OidcProof> {
        return this.#asking('return', async configuration => {
            const returned = new URL(this.#returnAddress);
            returned.search = query;
            const tokens = await authorizationCodeGrant(configuration, returned, {
                expectedState: checks.state,
                expectedNonce: checks.nonce,
                pkceCodeVerifier: checks.codeVerifier,
                idTokenExpected: true,
            });
            const claims = tokens.claims()!;
            if (!Subject.safeParse(claims.sub).success) {
                throw new SignInRefused('failed');
            }

            // the ID token may leave the email out; the email and its verification are read from the same place
            const said =
                claims.email === undefined && configuration.serverMetadata().userinfo_endpoint
                    ? await fetchUserInfo(configuration, tokens.access_token, claims.sub).catch((error: unknown) => {
                          this.#log('userinfo', failureOf(error).code);
                          return claims;
                      })
                    : claims;
            const { auth_time: authenticatedAt } = claims;
            return {
                who: { issuer: claims.iss, subject: claims.sub },
                email: Email.safeParse(said.email).data,
                emailVerified: said.email_verified === undefined ? undefined : isTrue(said.email_verified),
                name: typeof said.name === 'string' ? said.name : undefined,
                authenticatedAt: authenticatedAt === undefined ? undefined : new Date(authenticatedAt * 1000),
            };
        });
    }

    async #asking<T>(step: string, work: (configuration: Configuration) => Promise<T>): Promise<T> {
        try {
            return await work(await this.#configuration());
        } catch (error) {
            if (error instanceof SignInRefused) {
                throw error;
            }
            const { reason, code } = failureOf(error);
            this.#log(step, code);
            throw new SignInRefused(reason);
        }
    }

    #log(step: string, code: string) {
        this.logger?.warn('A sign-in through an identity provider did not go on', { method: this.method, step, code });
    }

    /** asked when first needed and kept for a while; a failure is not kept, so the next sign-in asks again */
    #configuration(): Promise<Configuration> {
        if (this.#known && Date.now() < this.#known.until) {
            return this.#known.configuration;
        }

        const { issuer, clientId, clientSecret } = this.provider;
        const server = new URL(issuer);
        const configuration = discovery(server, clientId, undefined, clientAuth(clientSecret), {
            timeout: TIMEOUT_S,
            // without the non-repudiation checks the library trusts the connection and does not verify the ID token's signature
            execute: [enableNonRepudiationChecks, ...(server.protocol === 'http:' ? [allowInsecureRequests] : [])],
        });
        const known = { configuration, until: Date.now() + METADATA_MS };
        this.#known = known;
        configuration.catch(() => {
            if (this.#known === known) {
                this.#known = null;
            }
        });
        return configuration;
    }
}

export function oidcAdapters(providers: OidcProvider[], editorUrl: string | undefined, logger?: Logger): Map<string, OidcAdapter> {
    if (!editorUrl) {
        if (providers.length > 0) {
            throw new Error('A provider needs the address of the editor to return to.');
        }
        return new Map();
    }
    return new Map(providers.map(provider => [provider.id, new OidcAdapter(provider, editorUrl, logger)]));
}
