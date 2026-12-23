import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Uint8Array): Buffer {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
}

/** `size`: the whole file's, filled up with a comment */
export function pngOf({
    width = 256,
    height = 256,
    shade = 0,
    size,
}: { width?: number; height?: number; shade?: number; size?: number } = {}) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header.set([8, 0], 8);
    const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width, shade)]);
    const file = (...extra: Buffer[]) =>
        new Uint8Array(
            Buffer.concat([
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                chunk('IHDR', header),
                ...extra,
                chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
                chunk('IEND', Buffer.alloc(0)),
            ]),
        );
    if (size === undefined) {
        return file();
    }
    return file(chunk('tEXt', Buffer.concat([Buffer.from('Comment\0'), Buffer.alloc(size - file().length - 20, 'a')])));
}

export const LARGEST_PHOTO = 200 * 1024;
