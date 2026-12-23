import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { UseCaseContext } from '#shared/use-cases/use-case-context';
import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { validate } from '#shared/use-cases/validate';
import { readPhotoFormat } from './photo-format';
import { users } from './user';
import { userName } from './user-name';
import { userPhotos, type PhotoFormat } from './user-photo';

type Own = Pick<UseCaseContext, 'db' | 'userId'>;

const RenameCommand = z.object({ name: userName() });

export async function rename(input: unknown, { db, userId }: Own): Promise<UseCaseResult<{ name: string }>> {
    const parsed = validate(RenameCommand, input);
    if (!parsed.ok) {
        return parsed;
    }

    const { name } = parsed.value;
    await db.orm.update(users).set({ name }).where(eq(users.id, userId));
    return success({ name });
}

export async function setPhoto(bytes: Uint8Array<ArrayBuffer>, { db, userId }: Own): Promise<UseCaseResult<{ photoVersion: string }>> {
    const format = await readPhotoFormat(bytes);
    if (!format.ok) {
        return format;
    }

    const photo = { version: crypto.randomUUID(), format: format.value, bytes };
    await db.orm
        .insert(userPhotos)
        .values({ userId, ...photo })
        .onConflictDoUpdate({ target: userPhotos.userId, set: photo });
    return success({ photoVersion: photo.version });
}

export async function removePhoto({ db, userId }: Own): Promise<{ photoVersion: null }> {
    await db.orm.delete(userPhotos).where(eq(userPhotos.userId, userId));
    return { photoVersion: null };
}

export type Photo = { version: string; format: PhotoFormat; bytes: Uint8Array<ArrayBuffer> };

/** For the user, who shares a workspace with them and the server admins: to anyone else it is as if there were none. */
export async function readPhoto(ofUser: string, { db, userId }: Own): Promise<UseCaseResult<Photo>> {
    const [photo] = await db.orm
        .select({ version: userPhotos.version, format: userPhotos.format, bytes: userPhotos.bytes })
        .from(userPhotos)
        .where(
            sql`${userPhotos.userId}::text = ${ofUser} AND (
                ${userPhotos.userId} = ${userId}
                OR EXISTS (SELECT 1 FROM users reader WHERE reader.id = ${userId} AND reader.is_admin)
                OR EXISTS (
                    SELECT 1 FROM workspace_members theirs JOIN workspace_members mine USING (workspace_id)
                    WHERE theirs.user_id = ${userPhotos.userId} AND mine.user_id = ${userId}
                )
            )`,
        );
    return photo ? success(photo) : fail('not-found', 'No photo.');
}
