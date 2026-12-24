import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { openDatabase, type Database } from '#shared/database/database';
import { createLogger, type LogFormat } from '#shared/logging/logger';
import { createApp } from '../../api/app';

setDefaultTimeout(30_000);

const TOKEN = 'the-token-of-the-hook';

describe('the access log', () => {
    let db: Database;
    let lines: string[];

    beforeAll(async () => {
        db = await openDatabase('memory://');
    });
    afterAll(() => db.close());
    beforeEach(() => {
        lines = [];
    });

    const appWith = (format: LogFormat, database = db) =>
        createApp(
            database,
            'DEV',
            undefined,
            createLogger({ service: 'api', level: 'debug', format, write: line => void lines.push(line) }),
        );

    test.each<[string, string, string]>([
        ['its call', 'POST', `/git/hook/acme/${TOKEN}`],
        ['through an address of the editor', 'POST', `/api/git/hook/acme/${TOKEN}`],
        ['another method', 'GET', `/git/hook/acme/${TOKEN}`],
        ['more after it', 'POST', `/git/hook/acme/${TOKEN}/x/${TOKEN}`],
        ['an address written in another way', 'POST', `/git/%68ook/acme/${TOKEN}`],
    ])('says which git hook was called and never its token: %s', async (_, method, path) => {
        for (const format of ['json', 'pretty'] as const) {
            lines = [];
            expect((await appWith(format).request(path, { method })).status).toBeGreaterThanOrEqual(400);
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(new RegExp(`${method} (/api)?/git/hook/acme/:token 40`));
            expect(lines[0]).not.toContain(TOKEN);
        }
    });

    test('nor when the call fails', async () => {
        const broken: Database = Object.create(db, { query: { value: () => Promise.reject(new Error('the database is down')) } });
        const answer = await appWith('json', broken).request(`/git/hook/acme/${TOKEN}`, { method: 'POST' });
        expect(answer.status).toBe(500);
        expect(lines).toHaveLength(2);
        expect(lines.join('\n')).toContain('the database is down');
        expect(lines.join('\n')).not.toContain(TOKEN);
    });

    test('has the whole path of any other address', async () => {
        await appWith('json').request('/w/acme/git/hook-token', { method: 'POST' });
        expect(JSON.parse(lines[0]!)).toMatchObject({ path: '/w/acme/git/hook-token' });
    });
});
