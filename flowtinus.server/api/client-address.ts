import { isIP, type BlockList } from 'node:net';
import type { Context } from 'hono';
import { addressFamily } from '#shared/config/trusted-proxies';

/** some proxies add the port: 203.0.113.9:4711, [2001:db8::1]:4711 */
const WITH_PORT = /^(?:\[([^\]]+)\](?::\d+)?|(\d+\.\d+\.\d+\.\d+):\d+)$/;

function parseAddress(text: string): string | null {
    const trimmed = text.trim();
    const [, v6, v4] = WITH_PORT.exec(trimmed) ?? [];
    const address = (v6 ?? v4 ?? trimmed).replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
    return isIP(address) ? address : null;
}

type BunServer = { requestIP?: (request: Request) => { address: string } | null };

/** The last address of X-Forwarded-For no trusted proxy added: anything before it was written by the client. */
export function clientAddress(c: Context, trusted: BlockList): string | null {
    const direct = parseAddress((c.env as BunServer | undefined)?.requestIP?.(c.req.raw)?.address ?? '');
    if (!direct) {
        return null;
    }

    let last = direct;
    for (const hop of (c.req.header('x-forwarded-for')?.split(',') ?? []).reverse()) {
        const address = trusted.check(last, addressFamily(last)) ? parseAddress(hop) : null;
        if (!address) {
            return last;
        }
        last = address;
    }
    return trusted.check(last, addressFamily(last)) ? direct : last;
}
