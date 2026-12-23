import { z } from 'zod';
import { isLocalHost } from './local-host';

export const PASSWORD_METHOD = 'password';

export type OidcProvider = {
    /** in the sessions, the links and the return address: changing it is changing the method, unlike the name */
    id: string;
    name: string;
    issuer: string;
    clientId: string;
    clientSecret?: string;
    trustEmailWhenUnverifiedClaimMissing: boolean;
};

export type SignInMethods = { password: boolean; providers: OidcProvider[] };

export const PASSWORD_ONLY: SignInMethods = { password: true, providers: [] };

export const methodIds = ({ password, providers }: SignInMethods): string[] => [
    ...(password ? [PASSWORD_METHOD] : []),
    ...providers.map(({ id }) => id),
];

const text = () => z.string('must be a text').trim().min(1, 'must not be empty');

function issuerProblem(value: string, httpAnywhere: boolean): string | null {
    if (!URL.canParse(value)) {
        return 'is not a valid URL';
    }
    const { protocol, hostname, search, hash, username, password } = new URL(value);
    if (protocol !== 'https:' && !(protocol === 'http:' && (httpAnywhere || isLocalHost(hostname)))) {
        return 'must be https, or http on localhost or in development (ENVIRONMENT=DEV with SEED_DEV=true)';
    }
    return search || hash || username || password ? 'must have no user, query or fragment' : null;
}

const Provider = (httpAnywhere: boolean) =>
    z.strictObject({
        id: z
            .string('must be a text')
            .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must have only lowercase letters, digits and hyphens, 40 at most')
            .refine(id => id !== PASSWORD_METHOD, `must not be "${PASSWORD_METHOD}"`),
        name: text(),
        issuer: text().superRefine((value, ctx) => {
            const message = issuerProblem(value, httpAnywhere);
            if (message) {
                ctx.addIssue({ code: 'custom', message });
            }
        }),
        clientId: text(),
        clientSecret: text().optional(),
        trustEmailWhenUnverifiedClaimMissing: z.boolean('must be true or false').default(false),
    });

/** throws saying what is wrong and where, never the value: it holds the client secrets */
export function oidcProviders(value: string | undefined, httpAnywhere: boolean): OidcProvider[] {
    if (!value?.trim()) {
        return [];
    }

    let list: unknown;
    try {
        list = JSON.parse(value);
    } catch {
        throw new Error('is not valid JSON');
    }
    if (!Array.isArray(list)) {
        throw new Error('must be a JSON list of providers: [{"id": ..., "name": ..., "issuer": ..., "clientId": ...}]');
    }

    const providers = list.map((item: unknown, index) => {
        const parsed = Provider(httpAnywhere).safeParse(item);
        if (parsed.success) {
            return parsed.data;
        }
        const issue = parsed.error.issues[0]!;
        const problem = issue.code === 'unrecognized_keys' ? `has an unknown field: ${issue.keys.join(', ')}` : issue.message;
        throw new Error(`provider ${index + 1}: ${[...issue.path.map(String), problem].join(' ')}`);
    });
    const repeated = providers.find(({ id }, index) => providers.findIndex(other => other.id === id) !== index);
    if (repeated) {
        throw new Error(`two providers have the id "${repeated.id}"`);
    }
    return providers;
}
