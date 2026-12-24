import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { setPassword } from '#features/authentication/password';
import { openDatabase, type Database } from '#shared/database/database';
import { insertUser } from '../helpers/workspaces';

describe('a password', () => {
    let db: Database;
    let user: string;
    beforeAll(async () => {
        db = await openDatabase('memory://');
        user = await insertUser(db);
    });
    afterAll(() => db.close());

    test('has 15 to 128 characters, counted as a person counts them, spaces and Unicode included', async () => {
        for (const good of ['a b c d e f g h', 'çãõéíúàêô ñ ü ß', '🦊🐙🦀🐢🦉🐝🦋🐌🐞🐜🦂🐍🦎🐊🐳', 'xk'.repeat(64)]) {
            expect(await setPassword(db, user, good), good).toMatchObject({ ok: true });
        }
        for (const bad of ['', 'fourteen chars', '🦊🐙🦀🐢🦉🐝🦋🐌🐞🐜🦂🐍🦎🐊', `${'xk'.repeat(64)}x`]) {
            expect(await setPassword(db, user, bad), bad).toMatchObject({ ok: false, error: { code: 'validation' } });
        }
    });

    test('needs no digit, symbol or capital', async () => {
        expect(await setPassword(db, user, 'only lowercase letters here')).toMatchObject({ ok: true });
    });

    test('is refused when it is a common one, whatever the case', async () => {
        for (const common of ['123456789012345', 'qwertyuiopasdfghjkl', 'PasswordPassword']) {
            expect(await setPassword(db, user, common), common).toMatchObject({
                ok: false,
                error: { message: expect.stringContaining('common') },
            });
        }
    });
});
