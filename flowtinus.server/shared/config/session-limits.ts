import type { SignInMethods } from './sign-in-methods';

export type SessionLimits = { idleDays: number; maxDays: number };

export type SessionConfig = { limits: SessionLimits; now: () => Date; methods: SignInMethods };

export const SESSION_LIMITS: SessionLimits = { idleDays: 7, maxDays: 30 };
