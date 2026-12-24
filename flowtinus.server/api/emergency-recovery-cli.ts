import { canServerAdminSignIn, EMERGENCY_LINK_MINUTES, makeEmergencyLink, type NoEmergencyLink } from '../features/authentication/emergency-recovery';
import { EMERGENCY_SESSION_MINUTES } from '../features/authentication/emergency-session';
import { appEditorUrl } from '../shared/config/app-editor-url';
import { appSignInMethods } from '../shared/config/app-sign-in-methods';
import { readAppSettings } from '../shared/config/app-settings';
import { openDatabaseOrExit } from '../shared/database/open-or-exit';

const REFUSED: Record<NoEmergencyLink, string> = {
    'not-set-up':
        'This server never had a server admin: make a setup code instead (bun run setup-code, or api/setup-code-cli.ts in Docker).',
    'unknown-email': 'No user of this server has this email. Use the current email of someone who has signed in before.',
    'never-active':
        'This user never signed in: only their invitation lets them in. Use the email of someone who has signed in before, who can then invite them again.',
};

function refuse(message: string): never {
    console.error(message);
    process.exit(1);
}

const config = readAppSettings();
if (config.localRepo) {
    refuse('This is a local server: it has no sign-in to recover.');
}
const [email, ...rest] = process.argv.slice(2);
if (!email?.trim() || rest.length > 0) {
    refuse('Say the email of the user to recover, and nothing else: bun run emergency-recovery <email>');
}

const page = new URL('/emergency', appEditorUrl(config));
const methods = appSignInMethods(config);
const db = await openDatabaseOrExit(config.databaseUrl);
const made = await makeEmergencyLink(db, email.trim(), new Date());
const notNeeded = await canServerAdminSignIn(db, methods);
await db.close();
if ('refused' in made) {
    refuse(REFUSED[made.refused]);
}

page.hash = made.token;
console.log(`Emergency link: ${page}`);
console.log(`Open it within ${EMERGENCY_LINK_MINUTES} minutes. It works once, for a session of ${EMERGENCY_SESSION_MINUTES} minutes.`);
console.log('It voids the one made before, and ends the emergency session that one opened.');
if (notNeeded) {
    console.log('A server admin has a way to sign in: if they still can, an access recovery link of theirs is enough.');
}
