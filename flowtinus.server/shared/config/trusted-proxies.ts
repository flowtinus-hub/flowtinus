import { BlockList, isIP } from 'node:net';

export const addressFamily = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** throws on an entry that is neither an address nor a range */
export function proxyList(entries: readonly string[]): BlockList {
    const list = new BlockList();
    for (const entry of entries) {
        const [address = '', prefix, more] = entry.split('/');
        const bits = prefix === undefined ? undefined : /^\d+$/.test(prefix) ? Number(prefix) : NaN;
        const widest = isIP(address) === 6 ? 128 : 32;
        if (!isIP(address) || more !== undefined || (bits !== undefined && !(bits <= widest))) {
            throw new Error(`"${entry}" is not an address or a range such as 10.0.0.0/8`);
        }
        if (bits === undefined) {
            list.addAddress(address, addressFamily(address));
        } else {
            list.addSubnet(address, bits, addressFamily(address));
        }
    }
    return list;
}
