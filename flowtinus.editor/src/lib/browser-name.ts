type Known = [pattern: RegExp, name: string];

/** the order matters: Edge and Opera also say Chrome, and Chrome also says Safari */
const BROWSERS: Known[] = [
    [/\bEdg(e|A|iOS)?\//, 'Edge'],
    [/\bOPR\//, 'Opera'],
    [/\b(Firefox|FxiOS)\//, 'Firefox'],
    [/\b(Chrome|CriOS)\//, 'Chrome'],
    [/\bSafari\//, 'Safari'],
];

/** the order matters: Android also says Linux, and an iPhone also says Mac OS X */
const SYSTEMS: Known[] = [
    [/\b(iPhone|iPad)\b/, 'iOS'],
    [/\bAndroid\b/, 'Android'],
    [/\bWindows\b/, 'Windows'],
    [/\bMac OS X\b/, 'macOS'],
    [/\bCrOS\b/, 'ChromeOS'],
    [/\bLinux\b/, 'Linux'],
];

const nameIn = (known: Known[], text: string) => known.find(([pattern]) => pattern.test(text))?.[1];

export function browserName(userAgent: string | null): string {
    const text = userAgent ?? '';
    const client = /^(?!Mozilla\/)\S+/.exec(text)?.[0];
    const browser = nameIn(BROWSERS, text) ?? client ?? 'Unknown browser';
    const system = nameIn(SYSTEMS, text);
    return system ? `${browser} on ${system}` : browser;
}
