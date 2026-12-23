import { fail, success, type UseCaseResult } from '#shared/use-cases/use-case-result';
import { PHOTO_FORMATS, type PhotoFormat } from './user-photo';

const SIDE = 256;
export const PHOTO_MAX_BYTES = 200 * 1024;

const refused = (photo: string) => fail('validation', photo, { photo });
const wrongFormat = () => refused('Use a PNG, JPEG or WebP image.');
const wrongDimensions = () => refused(`The photo must be ${SIDE} by ${SIDE} pixels.`);

/** What the bytes are, by decoding them: a header alone may say anything. */
export async function readPhotoFormat(bytes: Uint8Array): Promise<UseCaseResult<PhotoFormat>> {
    const image = () => new Bun.Image(bytes, { maxPixels: SIDE * SIDE });
    try {
        const { width, height, format } = await image().metadata();
        const known = PHOTO_FORMATS.find(f => f === format);
        if (!known) {
            return wrongFormat();
        }
        if (width !== SIDE || height !== SIDE) {
            return wrongDimensions();
        }
        await image().bytes();
        return success(known);
    } catch (error) {
        const code = String((error as { code?: unknown }).code);
        if (code === 'ERR_IMAGE_TOO_MANY_PIXELS') {
            return wrongDimensions();
        }
        if (code.startsWith('ERR_IMAGE_')) {
            return wrongFormat();
        }
        throw error;
    }
}
