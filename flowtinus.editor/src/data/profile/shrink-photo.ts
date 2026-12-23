const SIDE = 256;
const MAX_BYTES = 200 * 1024;

export const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

const encode = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.9));

/** the middle of the image, as the server takes a photo; null when it cannot be read as one */
export async function shrinkPhoto(file: File): Promise<Blob | null> {
    if (!PHOTO_TYPES.includes(file.type)) {
        return null;
    }
    const image = await createImageBitmap(file).catch(() => null);
    if (!image) {
        return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = SIDE;
    canvas.height = SIDE;
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    const side = Math.min(image.width, image.height);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
    image.close();

    // a browser that cannot write WebP answers a PNG, which may be too large
    const webp = await encode(canvas, 'image/webp');
    return webp && webp.size <= MAX_BYTES ? webp : encode(canvas, 'image/jpeg');
}
