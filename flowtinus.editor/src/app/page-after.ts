export type IsPage = (pathname: string) => boolean;

/** the address a provider or a sign-in goes on to: whoever wrote the link may have put anything there */
export function pageAfter(next: string | null, isPage: IsPage) {
    const home = { pathname: '/', search: '', hash: '' };
    const { origin } = window.location;
    if (!next || !URL.canParse(next, origin)) {
        return home;
    }
    const { origin: to, pathname, search, hash } = new URL(next, origin);
    return to === origin && isPage(pathname) ? { pathname, search, hash } : home;
}
