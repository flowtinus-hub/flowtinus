import type { BlockList } from 'node:net';

export type SessionLimits = { idleDays: number; maxDays: number };

export type SessionConfig = { limits: SessionLimits; proxies: BlockList; now: () => Date };

export const SESSION_LIMITS: SessionLimits = { idleDays: 7, maxDays: 30 };
