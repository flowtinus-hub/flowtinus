import { Hono } from 'hono';
import { PHOTO_MAX_BYTES } from '#features/users/photo-format';
import { readPhoto, removePhoto, rename, setPhoto } from '#features/users/profile';
import { toHttpError, toHttpResult } from '#shared/use-cases/to-http-result';
import type { AppEnv } from '../app-env';
import { noIdentityOnLocalServer } from '../middlewares/local-server';
import { bytesUpTo, jsonBody } from './request-input';

const TOO_LARGE = `The photo has more than ${PHOTO_MAX_BYTES / 1024} KB.`;

export function profileRoutes(local: boolean) {
    return new Hono<AppEnv>()
        .use('*', noIdentityOnLocalServer(local, 'profile to change'))
        .patch('/', async c => toHttpResult(c, await rename(await jsonBody(c), c.get('useCase'))))
        .put('/photo', async c => {
            const bytes = await bytesUpTo(c, PHOTO_MAX_BYTES);
            return bytes
                ? toHttpResult(c, await setPhoto(bytes, c.get('useCase')))
                : c.json({ error: { code: 'validation', message: TOO_LARGE, fields: { photo: TOO_LARGE } } }, 413);
        })
        .delete('/photo', async c => c.json(await removePhoto(c.get('useCase'))))
        .get('/photos/:userId', async c => {
            const photo = await readPhoto(c.req.param('userId'), c.get('useCase'));
            if (!photo.ok) {
                return toHttpError(c, photo.error);
            }

            const { version, format, bytes } = photo.value;
            c.header('cache-control', 'private, no-cache');
            c.header('etag', `"${version}"`);
            c.header('x-content-type-options', 'nosniff');
            return c.req.header('if-none-match')?.includes(version)
                ? c.body(null, 304)
                : c.body(bytes, 200, { 'content-type': `image/${format}` });
        });
}
