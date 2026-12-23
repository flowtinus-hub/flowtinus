import { AppSettingsError, type AppSettings } from './app-settings';
import { methodIds, type SignInMethods } from './sign-in-methods';

export function appSignInMethods({ signIn }: AppSettings): SignInMethods {
    if (methodIds(signIn).length === 0) {
        throw new AppSettingsError(
            'This server has no sign-in method: PASSWORD_SIGN_IN is false and OIDC_PROVIDERS has no provider. Nobody could enter.',
        );
    }

    return signIn;
}
