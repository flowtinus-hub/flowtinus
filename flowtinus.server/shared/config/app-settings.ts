import { existsSync, statSync } from 'node:fs';
import { LOCAL_ENVIRONMENT } from '@flowtinus/core';
import { join, resolve } from 'node:path';
import { LOG_FORMATS, LOG_LEVELS, type LogFormat, type ServerLogLevel } from '../logging/logger';
import { parseKeys, type KeyEntry } from '../crypto/keyring';
import { isLocalHost } from './local-host';
import { SESSION_LIMITS, type SessionLimits } from './session-limits';
import { oidcProviders, PASSWORD_ONLY, type SignInMethods } from './sign-in-methods';
import { proxyList } from './trusted-proxies';

/*
 * The instance's configuration, read once from the environment (Bun loads flowtinus.server/.env). Each environment (DEV,
 * STAGING, PROD...) is its own instance of the product, so these values say which one this process is.
 * Settings an environment manager changes at runtime (e.g. readonly) live in the `settings` table, not here.
 */

export type AppSettings = {
    /** Postgres connection (docker-compose.yml in development); 'memory://' = PGlite in memory (tests); required to start */
    databaseUrl?: string;
    environment: string;
    seedDev: boolean;
    port: number;
    /** how many workers the supervisor starts = how many runs it executes at the same time (one worker = one run) */
    workers: number;
    workerTags: string[];
    fireAndForgetPerWorker: number;
    workerColor?: string;
    editorUrl?: string;
    session: SessionLimits;
    signIn: SignInMethods;
    trustedProxies: string[];
    auditRetentionDays: number;
    /** the keys that encrypt the secrets (SECRETS_KEYS, the last one encrypts); empty = the fixed dev key, where appKeyring allows it */
    secretsKeys: KeyEntry[];
    gitClonesDir?: string;
    localRepo?: string;
    logLevel: ServerLogLevel;
    logFormat: LogFormat;
};

export const hasDevDefaults = (config: Pick<AppSettings, 'seedDev' | 'localRepo'>): boolean =>
    config.seedDev || config.localRepo !== undefined;

export const DEV_DEFAULTS_ONLY = 'Only a local server and development (ENVIRONMENT=DEV with SEED_DEV=true) go without it.';

export class AppSettingsError extends Error {
    override name = 'AppSettingsError';
}

function integer(name: string, value: string | undefined, fallback: number, min: number, max = Infinity): number {
    if (value === undefined || value.trim() === '') {
        return fallback;
    }

    const n = Number(value);
    if (!Number.isInteger(n) || n < min) {
        throw new AppSettingsError(`${name} must be an integer >= ${min} (got "${value}").`);
    }

    if (n > max) {
        throw new AppSettingsError(`${name} must be at most ${max} (got "${value}").`);
    }

    return n;
}

function list(value: string | undefined, fallback: string[]): string[] {
    const items = (value ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    return items.length > 0 ? items : fallback;
}

function bool(name: string, value: string | undefined): boolean {
    const v = value?.trim().toLowerCase();
    if (v && v !== 'true' && v !== 'false') {
        throw new AppSettingsError(`${name} must be true or false (got "${value}").`);
    }

    return v === 'true';
}

function publicUrl(name: string, value: string | undefined): string | undefined {
    if (!value?.trim()) {
        return undefined;
    }

    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new AppSettingsError(`${name} is not a valid URL (got "${value}").`);
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) {
        throw new AppSettingsError(`${name} must be https, or http on localhost (got "${value}").`);
    }

    return url.toString();
}

function readSeedDev(value: string | undefined, environment: string): boolean {
    const on = bool('SEED_DEV', value);
    if (on && environment !== 'DEV') {
        throw new AppSettingsError(
            `SEED_DEV=true is only for ENVIRONMENT=DEV (got "${environment}"): it makes a server admin with a known token.`,
        );
    }

    return on;
}

function keys(value: string | undefined): KeyEntry[] {
    try {
        return parseKeys(value);
    } catch (e) {
        throw new AppSettingsError((e as Error).message);
    }
}

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback: T): T {
    const v = value?.trim().toLowerCase();
    if (!v) {
        return fallback;
    }
    if (!(allowed as readonly string[]).includes(v)) {
        throw new AppSettingsError(`${name} must be one of ${allowed.join(', ')} (got "${value}").`);
    }

    return v as T;
}

function gitClonePath(name: string, value: string | undefined): string | undefined {
    if (!value?.trim()) {
        return undefined;
    }

    const path = resolve(value.trim());
    if (!existsSync(path) || !statSync(path).isDirectory() || !existsSync(join(path, '.git'))) {
        throw new AppSettingsError(`${name} must be the folder of a git clone, its .git included (got "${value}").`);
    }

    return path;
}

export const WORKER_COLORS: Record<string, string> = {
    red: '#ef4444',
    orange: '#f97316',
    amber: '#f59e0b',
    yellow: '#eab308',
    lime: '#84cc16',
    green: '#22c55e',
    emerald: '#10b981',
    teal: '#14b8a6',
    cyan: '#06b6d4',
    sky: '#0ea5e9',
    blue: '#3b82f6',
    indigo: '#6366f1',
    violet: '#8b5cf6',
    purple: '#a855f7',
    fuchsia: '#d946ef',
    pink: '#ec4899',
    rose: '#f43f5e',
};

function color(name: string, value: string | undefined): string | undefined {
    const v = value?.trim().toLowerCase();
    if (!v) {
        return undefined;
    }

    const named = WORKER_COLORS[v];
    if (named) {
        return named;
    }

    const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
    if (!hex) {
        throw new AppSettingsError(`${name} must be a color name (${Object.keys(WORKER_COLORS).join(', ')}) or #rrggbb (got "${value}").`);
    }

    return `#${hex.length === 3 ? [...hex].map(d => d + d).join('') : hex}`;
}

function sessionLimits(env: Record<string, string | undefined>): SessionLimits {
    const idleDays = integer('SESSION_IDLE_DAYS', env.SESSION_IDLE_DAYS, SESSION_LIMITS.idleDays, 1);
    const maxDays = integer('SESSION_MAX_DAYS', env.SESSION_MAX_DAYS, Math.max(SESSION_LIMITS.maxDays, idleDays), 1);
    if (maxDays < idleDays) {
        throw new AppSettingsError(`SESSION_MAX_DAYS (${maxDays}) must not be less than SESSION_IDLE_DAYS (${idleDays}).`);
    }

    return { idleDays, maxDays };
}

function signInMethods(env: Record<string, string | undefined>, seedDev: boolean): SignInMethods {
    const password = env.PASSWORD_SIGN_IN?.trim() ? bool('PASSWORD_SIGN_IN', env.PASSWORD_SIGN_IN) : true;
    try {
        return { password, providers: oidcProviders(env.OIDC_PROVIDERS, seedDev) };
    } catch (e) {
        throw new AppSettingsError(`OIDC_PROVIDERS: ${(e as Error).message}.`);
    }
}

function proxies(value: string | undefined): string[] {
    const entries = list(value, []);
    try {
        proxyList(entries);
    } catch (e) {
        throw new AppSettingsError(`TRUSTED_PROXIES: ${(e as Error).message}.`);
    }

    return entries;
}

export function readAppSettings(env: Record<string, string | undefined> = process.env): AppSettings {
    const localRepo = gitClonePath('LOCAL_REPO', env.LOCAL_REPO);
    const environment = localRepo ? LOCAL_ENVIRONMENT : env.ENVIRONMENT?.trim() || 'DEV';
    if (!localRepo && environment === LOCAL_ENVIRONMENT) {
        throw new AppSettingsError('ENVIRONMENT=LOCAL is reserved for servers with LOCAL_REPO. Choose another environment name.');
    }
    const seedDev = !localRepo && readSeedDev(env.SEED_DEV, environment);
    return {
        databaseUrl: env.DATABASE_URL?.trim() || undefined,
        environment,
        seedDev,
        port: integer('API_PORT', env.API_PORT, 5190, 1),
        workers: integer('WORKERS', env.WORKERS, 1, 1),
        workerTags: list(env.WORKER_TAGS, ['default']),
        workerColor: color('WORKER_COLOR', env.WORKER_COLOR),
        fireAndForgetPerWorker: integer('FIRE_AND_FORGET_PER_WORKER', env.FIRE_AND_FORGET_PER_WORKER, 4, 1),
        editorUrl:
            publicUrl('EDITOR_URL', env.EDITOR_URL) ?? (hasDevDefaults({ seedDev, localRepo }) ? 'http://localhost:5180' : undefined),
        session: sessionLimits(env),
        signIn: localRepo ? PASSWORD_ONLY : signInMethods(env, seedDev),
        trustedProxies: proxies(env.TRUSTED_PROXIES),
        auditRetentionDays: integer('AUDIT_RETENTION_DAYS', env.AUDIT_RETENTION_DAYS, 365, 1, 36_500),
        secretsKeys: keys(env.SECRETS_KEYS),
        gitClonesDir: env.GIT_CLONES_DIR?.trim() || undefined,
        localRepo,
        logLevel: oneOf('LOG_LEVEL', env.LOG_LEVEL, LOG_LEVELS, 'info'),
        logFormat: oneOf('LOG_FORMAT', env.LOG_FORMAT, LOG_FORMATS, 'pretty'),
    };
}
