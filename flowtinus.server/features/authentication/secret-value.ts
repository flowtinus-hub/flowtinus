export const newSecretValue = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

/** what the database keeps in its place */
export const hashOfSecret = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest('hex');
