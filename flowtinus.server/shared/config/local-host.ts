const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export const isLocalHost = (hostname: string): boolean => LOCAL_NAMES.has(hostname) || hostname.endsWith('.localhost');
