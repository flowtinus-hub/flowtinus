import { customType, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './user';

export const PHOTO_FORMATS = ['png', 'jpeg', 'webp'] as const;

export type PhotoFormat = (typeof PHOTO_FORMATS)[number];

const bytea = customType<{ data: Uint8Array<ArrayBuffer>; driverData: Uint8Array }>({
    dataType: () => 'bytea',
    fromDriver: value => new Uint8Array(value),
});

export const userPhotos = pgTable('user_photos', {
    userId: uuid('user_id')
        .primaryKey()
        .references(() => users.id),
    version: uuid('version').notNull(),
    format: text('format').$type<PhotoFormat>().notNull(),
    bytes: bytea('bytes').notNull(),
});
