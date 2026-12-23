import { AppSettingsError, DEV_DEFAULTS_ONLY, type AppSettings } from './app-settings';

export function appEditorUrl(config: AppSettings): string {
    if (!config.editorUrl) {
        throw new AppSettingsError(
            `EDITOR_URL is required: the editor's public address, such as https://flowtinus.example.com. ${DEV_DEFAULTS_ONLY}`,
        );
    }

    return config.editorUrl;
}
