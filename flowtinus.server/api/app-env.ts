import type { ApiScope } from '#features/api-tokens/api-tokens';
import type { EmergencySession } from '#features/authentication/emergency-session';
import type { SessionIdentity } from '#features/authentication/session';
import type { RunScope } from '#features/api-tokens/run-scope';
import type { RequestClient, UseCaseContext } from '#shared/use-cases/use-case-context';

export type AppEnv = {
    Variables: {
        useCase: UseCaseContext;
        /** unset on a local server, which has no sign-in, and in the MCP */
        session?: SessionIdentity;
        /** only in the routes of the emergency recovery, never with a `session` */
        emergency?: EmergencySession;
        stillSignedIn: () => Promise<boolean>;
        client: RequestClient;
        /** what the request's personal access token may do (bearerAuth: the MCP); unset on the editor's routes */
        scopes?: ApiScope[];
        /** what the token's runs:execute may run (bearerAuth); null: any flow, with the user's approval */
        runScope?: RunScope | null;
    };
};
