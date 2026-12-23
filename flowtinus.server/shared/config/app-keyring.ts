import { DEV_KEY, Keyring } from '../crypto/keyring';
import { AppSettingsError, DEV_DEFAULTS_ONLY, hasDevDefaults, type AppSettings } from './app-settings';

export function appKeyring(config: AppSettings, warn: (line: string) => void = console.warn): Keyring {
    if (config.secretsKeys.length > 0) {
        return new Keyring(config.secretsKeys);
    }

    if (!hasDevDefaults(config)) {
        const fixed = `${DEV_KEY.version}:${Buffer.from(DEV_KEY.key).toString('base64')}`;
        throw new AppSettingsError(
            `SECRETS_KEYS is required (see .env.example). ${DEV_DEFAULTS_ONLY} To keep reading secrets stored with the fixed dev key, list it before yours: SECRETS_KEYS=${fixed},v1:<base64 of 32 bytes>.`,
        );
    }

    warn('SECRETS_KEYS is not set: using the DEV key. Never store real secrets this way.');
    return new Keyring([DEV_KEY]);
}
