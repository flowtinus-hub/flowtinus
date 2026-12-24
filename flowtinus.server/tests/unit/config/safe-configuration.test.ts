import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appEditorUrl } from '#shared/config/app-editor-url';
import { appKeyring } from '#shared/config/app-keyring';
import { readAppSettings } from '#shared/config/app-settings';
import { DEV_KEY, Keyring } from '#shared/crypto/keyring';

const REAL_KEY = `v1:${Buffer.alloc(32, 9).toString('base64')}`;
const quiet = () => {};

let dir: string;
let clone: string;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flowtinus-config-'));
    clone = join(dir, 'flows');
    await mkdir(join(clone, '.git'), { recursive: true });
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('SEED_DEV', () => {
    test('is off unless said, whatever the environment is called', () => {
        expect(readAppSettings({ ENVIRONMENT: 'DEV' }).seedDev).toBe(false);
        expect(readAppSettings({}).seedDev).toBe(false);
        expect(readAppSettings({ ENVIRONMENT: 'DEV', SEED_DEV: 'false' }).seedDev).toBe(false);
        expect(readAppSettings({ ENVIRONMENT: 'DEV', SEED_DEV: ' ' }).seedDev).toBe(false);
    });

    test('is on in DEV when said', () => {
        expect(readAppSettings({ ENVIRONMENT: 'DEV', SEED_DEV: 'true' }).seedDev).toBe(true);
        expect(readAppSettings({ SEED_DEV: 'TRUE' }).seedDev).toBe(true);
    });

    test('is refused in any other environment, and when it is neither true nor false', () => {
        expect(() => readAppSettings({ ENVIRONMENT: 'PROD', SEED_DEV: 'true' })).toThrow('SEED_DEV');
        expect(() => readAppSettings({ ENVIRONMENT: 'dev', SEED_DEV: 'true' })).toThrow('SEED_DEV');
        expect(() => readAppSettings({ ENVIRONMENT: 'DEV', SEED_DEV: 'yes' })).toThrow('SEED_DEV must be true or false');
    });

    test('a local server has a seed of its own and takes no other', () => {
        expect(readAppSettings({ LOCAL_REPO: clone, SEED_DEV: 'true' }).seedDev).toBe(false);
    });
});

describe('the fixed encryption key', () => {
    test('serves development and a local server, with a warning', () => {
        for (const env of [{ ENVIRONMENT: 'DEV', SEED_DEV: 'true' }, { LOCAL_REPO: clone }]) {
            const warnings: string[] = [];
            expect(appKeyring(readAppSettings(env), line => warnings.push(line)).currentVersion).toBe('dev');
            expect(warnings).toHaveLength(1);
        }
    });

    test('is refused everywhere else, an environment called DEV included', () => {
        expect(() => appKeyring(readAppSettings({ ENVIRONMENT: 'DEV' }), quiet)).toThrow('SECRETS_KEYS is required');
        expect(() => appKeyring(readAppSettings({ ENVIRONMENT: 'PROD' }), quiet)).toThrow('SECRETS_KEYS is required');
    });

    test('the refusal gives the entry that keeps the secrets stored with it readable', async () => {
        const stored = await new Keyring([DEV_KEY]).encrypt('hunter2', 'id', 'name');
        let message = '';
        try {
            appKeyring(readAppSettings({ ENVIRONMENT: 'DEV' }), quiet);
        } catch (error) {
            message = (error as Error).message;
        }
        const entry = /dev:[A-Za-z0-9+/=]+/.exec(message)?.[0];
        const rotated = appKeyring(readAppSettings({ ENVIRONMENT: 'DEV', SECRETS_KEYS: `${entry},${REAL_KEY}` }), quiet);
        expect(await rotated.decrypt(stored, 'id', 'name')).toBe('hunter2');
        expect(rotated.currentVersion).toBe('v1');
    });
});

describe('EDITOR_URL', () => {
    test('defaults to the dev editor in development and on a local server', () => {
        expect(appEditorUrl(readAppSettings({ ENVIRONMENT: 'DEV', SEED_DEV: 'true' }))).toBe('http://localhost:5180');
        expect(appEditorUrl(readAppSettings({ LOCAL_REPO: clone }))).toBe('http://localhost:5180');
    });

    test('is required everywhere else, an environment called DEV included', () => {
        expect(() => appEditorUrl(readAppSettings({ ENVIRONMENT: 'DEV' }))).toThrow('EDITOR_URL is required');
        expect(() => appEditorUrl(readAppSettings({ ENVIRONMENT: 'PROD' }))).toThrow('EDITOR_URL is required');
    });

    test('is https, or http on this machine only', () => {
        const read = (EDITOR_URL: string) => appEditorUrl(readAppSettings({ ENVIRONMENT: 'PROD', EDITOR_URL }));
        expect(read('https://flows.example.com')).toBe('https://flows.example.com/');
        expect(read('http://localhost:5180')).toBe('http://localhost:5180/');
        expect(read('http://127.0.0.1:5180')).toBe('http://127.0.0.1:5180/');
        expect(read('http://[::1]:5180')).toBe('http://[::1]:5180/');
        expect(() => read('http://flows.example.com')).toThrow('EDITOR_URL must be https');
        expect(() => read('http://localhost.example.com')).toThrow('EDITOR_URL must be https');
        expect(() => read('ftp://localhost')).toThrow('EDITOR_URL must be https');
        expect(() => read('flows')).toThrow('EDITOR_URL is not a valid URL');
    });
});
