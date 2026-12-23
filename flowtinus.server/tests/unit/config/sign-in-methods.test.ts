import { describe, expect, test } from 'bun:test';
import { appSignInMethods } from '#shared/config/app-sign-in-methods';
import { readAppSettings } from '#shared/config/app-settings';

const COMPANY = {
    id: 'company',
    name: 'The company',
    issuer: 'https://id.example.com/realms/all',
    clientId: 'flowtinus',
    clientSecret: 'hunter2-hunter2',
};
const PROD = { ENVIRONMENT: 'PROD' };
const read = (env: Record<string, string>) => appSignInMethods(readAppSettings({ ...PROD, ...env }));
const providers = (...list: unknown[]) => ({ OIDC_PROVIDERS: JSON.stringify(list) });

describe('the sign-in methods', () => {
    test('are the password alone unless said', () => {
        expect(read({})).toEqual({ password: true, providers: [] });
        expect(read({ PASSWORD_SIGN_IN: ' ', OIDC_PROVIDERS: ' ' })).toEqual({ password: true, providers: [] });
    });

    test('are the password and several providers, or providers only', () => {
        const partner = {
            id: 'partner-2',
            name: 'Partner',
            issuer: 'http://localhost:8181/realms/x',
            clientId: 'public',
            trustEmailWhenUnverifiedClaimMissing: true,
            linkByEmail: true,
            provision: true,
            provisionDomains: ['Example.com', 'sub.example.org'],
        };
        const both = [
            { ...COMPANY, trustEmailWhenUnverifiedClaimMissing: false, linkByEmail: false, provision: false },
            { ...partner, provisionDomains: ['example.com', 'sub.example.org'] },
        ];
        expect(read(providers(COMPANY, partner))).toEqual({ password: true, providers: both });
        expect(read({ PASSWORD_SIGN_IN: 'false', ...providers(COMPANY, partner) })).toEqual({ password: false, providers: both });
    });

    test('are at least one', () => {
        expect(() => read({ PASSWORD_SIGN_IN: 'false' })).toThrow('no sign-in method');
        expect(() => read({ PASSWORD_SIGN_IN: 'false', OIDC_PROVIDERS: '[]' })).toThrow('no sign-in method');
        expect(() => read({ PASSWORD_SIGN_IN: 'no' })).toThrow('PASSWORD_SIGN_IN must be true or false');
    });

    test.each<[string, string | unknown[], string]>([
        ['no JSON', '[{"clientSecret":"hunter2-hunter2"', 'is not valid JSON'],
        ['no list', JSON.stringify(COMPANY), 'must be a JSON list of providers'],
        ['no object', ['hunter2-hunter2'], 'provider 1: '],
        ['an id missing', [{ ...COMPANY, id: undefined }], 'provider 1: id must be a text'],
        ['an id with a space', [{ ...COMPANY, id: 'the company' }], 'provider 1: id must have only lowercase letters'],
        ['the id of the password', [{ ...COMPANY, id: 'password' }], 'provider 1: id must not be "password"'],
        ['an id twice', [COMPANY, COMPANY], 'two providers have the id "company"'],
        ['an empty name', [{ ...COMPANY, name: ' ' }], 'provider 1: name must not be empty'],
        ['no client', [COMPANY, { ...COMPANY, id: 'b', clientId: undefined }], 'provider 2: clientId must be a text'],
        ['an empty secret', [{ ...COMPANY, clientSecret: '' }], 'provider 1: clientSecret must not be empty'],
        ['an issuer that is no URL', [{ ...COMPANY, issuer: 'id' }], 'provider 1: issuer is not a valid URL'],
        ['an http issuer', [{ ...COMPANY, issuer: 'http://id.example.com' }], 'provider 1: issuer must be https'],
        ['an issuer with a password', [{ ...COMPANY, issuer: 'https://a:hunter2-hunter2@id.example.com' }], 'issuer must have no user'],
        [
            'a trust that is no boolean',
            [{ ...COMPANY, trustEmailWhenUnverifiedClaimMissing: 'yes' }],
            'trustEmailWhenUnverifiedClaimMissing must be true or false',
        ],
        ['a link by email that is no boolean', [{ ...COMPANY, linkByEmail: 1 }], 'provider 1: linkByEmail must be true or false'],
        ['domains without provisioning', [{ ...COMPANY, provisionDomains: ['a.com'] }], 'provisionDomains needs "provision": true'],
        ['no domain', [{ ...COMPANY, provision: true, provisionDomains: [] }], 'provisionDomains must have a domain'],
        ['one domain, not a list', [{ ...COMPANY, provision: true, provisionDomains: 'a.com' }], 'provisionDomains must be a list'],
        ['any subdomain', [{ ...COMPANY, provision: true, provisionDomains: ['*.a.com'] }], 'provisionDomains 0 must be a domain'],
        ['an email for a domain', [{ ...COMPANY, provision: true, provisionDomains: ['@a.com'] }], 'provisionDomains 0 must be a domain'],
        ['a field nobody knows', [{ ...COMPANY, secret: 'hunter2-hunter2' }], 'provider 1: has an unknown field: secret'],
    ])('with %s are refused, saying where and never the secret', (_, value, message) => {
        let error = '';
        try {
            read({ OIDC_PROVIDERS: typeof value === 'string' ? value : JSON.stringify(value) });
        } catch (e) {
            error = (e as Error).message;
        }
        expect(error).toStartWith('OIDC_PROVIDERS: ');
        expect(error).toContain(message);
        expect(error).not.toContain('hunter2');
    });

    test('take an http issuer elsewhere only in development', () => {
        const http = providers({ ...COMPANY, issuer: 'http://keycloak:8080/realms/x' });
        expect(() => read(http)).toThrow('issuer must be https');
        expect(() => read({ ...http, ENVIRONMENT: 'DEV' })).toThrow('issuer must be https');
        expect(read({ ...http, ENVIRONMENT: 'DEV', SEED_DEV: 'true' }).providers).toHaveLength(1);
    });
});
