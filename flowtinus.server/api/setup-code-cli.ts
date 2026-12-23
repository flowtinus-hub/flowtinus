import { makeSetupCode, SETUP_CODE_MINUTES } from '../features/authentication/setup';
import { appEditorUrl } from '../shared/config/app-editor-url';
import { readAppSettings } from '../shared/config/app-settings';
import { openDatabaseOrExit } from '../shared/database/open-or-exit';

const config = readAppSettings();
if (config.localRepo) {
    console.error('This is a local server: it has no setup.');
    process.exit(1);
}

const page = new URL('/setup', appEditorUrl(config));
const db = await openDatabaseOrExit(config.databaseUrl);
const code = await makeSetupCode(db, new Date());
await db.close();
if (!code) {
    console.error('This server already has, or had, a server admin: there is no setup code to make.');
    process.exit(1);
}

console.log(`Setup code: ${code}`);
console.log(`Type it at ${page} within ${SETUP_CODE_MINUTES} minutes. It works once, and voids the one made before.`);
