import { describe, expect, test } from 'bun:test';
import { readAppSettings } from '#shared/config/app-settings';

describe('SESSION_IDLE_DAYS and SESSION_MAX_DAYS', () => {
    const session = (SESSION_IDLE_DAYS?: string, SESSION_MAX_DAYS?: string) =>
        readAppSettings({ SESSION_IDLE_DAYS, SESSION_MAX_DAYS }).session;

    test('7 and 30 by default; the longest is never less than the idle one', () => {
        expect(session()).toEqual({ idleDays: 7, maxDays: 30 });
        expect(session('1', '2')).toEqual({ idleDays: 1, maxDays: 2 });
        expect(session('60')).toEqual({ idleDays: 60, maxDays: 60 });
        expect(() => session('10', '5')).toThrow('SESSION_MAX_DAYS');
        expect(() => session('0')).toThrow('SESSION_IDLE_DAYS');
    });
});

test('AUDIT_RETENTION_DAYS: 365 by default, a day at least, 100 years at most', () => {
    const days = (AUDIT_RETENTION_DAYS?: string) => readAppSettings({ AUDIT_RETENTION_DAYS }).auditRetentionDays;
    expect([days(), days('90'), days('36500')]).toEqual([365, 90, 36_500]);
    for (const refused of ['0', '36501', '1e300']) {
        expect(() => days(refused), refused).toThrow('AUDIT_RETENTION_DAYS');
    }
});

describe('TRUSTED_PROXIES', () => {
    const proxies = (TRUSTED_PROXIES?: string) => readAppSettings({ TRUSTED_PROXIES }).trustedProxies;

    test('addresses and ranges, none by default', () => {
        expect(proxies()).toEqual([]);
        expect(proxies('10.0.0.0/8, 192.168.0.1,fd00::/8')).toEqual(['10.0.0.0/8', '192.168.0.1', 'fd00::/8']);
    });

    test('anything else is refused, naming the variable and the entry', () => {
        for (const entry of ['proxy.internal', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/8/8', '*']) {
            expect(() => proxies(`10.0.0.1,${entry}`), entry).toThrow(`TRUSTED_PROXIES: "${entry}"`);
        }
    });
});
