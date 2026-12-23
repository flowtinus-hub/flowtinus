import { z } from 'zod';
import { plainText } from '#shared/use-cases/validate';
import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const USER_STATUSES = ['invited', 'active', 'deactivated'] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

export const UserName = plainText().trim().min(1, 'Required').max(100, 'At most 100 characters');

export const UserEmail = plainText().trim().min(1, 'Required').max(320, 'Too long').pipe(z.email('Not an email'));

export const users = pgTable('users', {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    handle: text('handle').notNull(),
    isAdmin: boolean('is_admin').notNull().default(false),
    status: text('status').$type<UserStatus>().notNull().default('active'),
    activatedAt: timestamp('activated_at', { withTimezone: true }).defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
