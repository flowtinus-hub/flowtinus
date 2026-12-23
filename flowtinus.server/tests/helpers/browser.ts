import type { createApp } from '../../api/app';

type App = Pick<ReturnType<typeof createApp>, 'request'>;

/** one browser: it keeps its cookies from one request to the next */
export class Browser {
    readonly cookies = new Map<string, string>();

    constructor(
        private readonly app: () => App,
        private readonly origin = 'http://localhost',
    ) {}

    async send(method: string, path: string, body?: unknown, address?: string) {
        const answer = await this.app().request(
            path,
            {
                method,
                headers: {
                    origin: this.origin,
                    'content-type': 'application/json',
                    cookie: [...this.cookies].map(pair => pair.join('=')).join('; '),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            },
            address ? { requestIP: () => ({ address, family: 'IPv4', port: 1 }) } : undefined,
        );
        for (const cookie of answer.headers.getSetCookie()) {
            const [name, value] = cookie.split(';')[0]!.split('=') as [string, string];
            this.cookies.set(name, value);
        }
        const text = await answer.text();
        return {
            status: answer.status,
            location: answer.headers.get('location'),
            body: (text && JSON.parse(text)) as any,
            headers: answer.headers,
        };
    }

    get = (path: string) => this.send('GET', path);
    post = (path: string, body?: unknown) => this.send('POST', path, body);

    async startSignIn(method: string, body: Record<string, unknown>): Promise<string> {
        const { status, body: answer } = await this.post(`/auth/oidc/${method}/start`, body);
        if (status !== 200) {
            throw new Error(`The sign-in did not start: ${status} ${JSON.stringify(answer)}`);
        }
        return answer.url as string;
    }

    /** the proxy takes /api away; where the browser ends up, without the origin */
    async comeBack(address: URL): Promise<string> {
        const { status, location } = await this.get(`${address.pathname.replace(/^\/api/, '')}${address.search}`);
        if (status !== 302 || !location?.startsWith(`${this.origin}/`)) {
            throw new Error(`The return did not go to the editor: ${status} ${location}`);
        }
        return location.slice(this.origin.length);
    }
}
