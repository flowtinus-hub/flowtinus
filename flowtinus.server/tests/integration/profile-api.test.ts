import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { openDatabase, type Database } from '#shared/database/database';
import { createApp } from '../../api/app';
import { LARGEST_PHOTO, pngOf } from '../helpers/photos';
import { signedIn } from '../helpers/signed-in';
import { insertMember, insertUser, insertWorkspace, wsPath } from '../helpers/workspaces';

setDefaultTimeout(30_000);

describe("the user's own profile", () => {
    let db: Database;
    let app: ReturnType<typeof createApp>;
    let workspaceId: string;
    let ana: string;
    let bia: string;

    const send = async (userId: string, method: string, path: string, body?: RequestInit['body'], headers: Record<string, string> = {}) =>
        app.request(path, { method, headers: { ...(await signedIn(db, userId)), ...headers }, body });
    const json = async (answer: Response | Promise<Response>) => (await (await answer).json()) as any;
    const rename = (userId: string, fields: unknown) =>
        send(userId, 'PATCH', '/profile', JSON.stringify(fields), { 'content-type': 'application/json' });
    const setPhoto = (userId: string, photo: RequestInit['body'], type = 'image/png') =>
        send(userId, 'PUT', '/profile/photo', photo, { 'content-type': type });
    const removePhoto = (userId: string) => send(userId, 'DELETE', '/profile/photo');
    const photoOf = (reader: string, userId: string, headers?: Record<string, string>) =>
        send(reader, 'GET', `/profile/photos/${userId}`, undefined, headers);
    const me = (userId: string) => json(send(userId, 'GET', '/me'));
    const bytesOf = async (answer: Response) => new Uint8Array(await answer.arrayBuffer());

    beforeAll(async () => {
        db = await openDatabase('memory://');
        app = createApp(db, 'DEV');
    });
    afterAll(() => db.close());
    beforeEach(async () => {
        workspaceId = crypto.randomUUID();
        await insertWorkspace(db, workspaceId);
        ana = await insertMember(db, workspaceId, { name: 'Ana Silva' });
        bia = await insertMember(db, workspaceId, { name: 'Bia', role: 'viewer' });
    });

    describe('the name', () => {
        test('is changed by its user, and others see it; the handle stays', async () => {
            const before = await me(ana);
            const answer = await rename(ana, { name: '  Ana Souza ' });
            expect(answer.status).toBe(200);
            expect(await answer.json()).toEqual({ name: 'Ana Souza' });
            expect(await me(ana)).toEqual({ ...before, name: 'Ana Souza' });
            const members = await json(send(bia, 'GET', wsPath(workspaceId, '/members')));
            expect(members.items.find((m: { userId: string }) => m.userId === ana).name).toBe('Ana Souza');
        });

        test('is refused when empty, too long, or not one git takes as an author', async () => {
            for (const name of ['', '   ', 'a'.repeat(101), 'Ana\0', 'Ana\nSilva', 'Ana\x1fSilva', '<>', '...', 7, undefined]) {
                const answer = await rename(ana, { name });
                expect(answer.status, String(name)).toBe(400);
                expect((await json(answer)).error.fields.name).toBeString();
            }
            expect((await send(ana, 'PATCH', '/profile', 'not json')).status).toBe(400);
            expect((await me(ana)).name).toBe('Ana Silva');
        });

        test("changes nothing else, and nobody else's", async () => {
            const [anaBefore, biaBefore] = [await me(ana), await me(bia)];
            const fields = { id: bia, userId: bia, email: 'root@example.com', handle: 'root', isAdmin: true };
            expect((await rename(ana, { ...fields, name: 'Ana S.' })).status).toBe(200);
            expect(await me(ana)).toEqual({ ...anaBefore, name: 'Ana S.' });
            expect(await me(bia)).toEqual(biaBefore);
        });
    });

    describe('the photo', () => {
        test('is a PNG, a JPEG or a WebP, served as what it is whatever the browser called it', async () => {
            const png = pngOf();
            const photos = {
                'image/png': png,
                'image/jpeg': await new Bun.Image(png).jpeg().bytes(),
                'image/webp': await new Bun.Image(png).webp().bytes(),
            };
            for (const [type, photo] of Object.entries(photos)) {
                expect((await setPhoto(ana, photo, 'text/html')).status, type).toBe(200);
                const answer = await photoOf(ana, ana);
                expect(answer.status).toBe(200);
                expect(answer.headers.get('content-type')).toBe(type);
                expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
                expect(await bytesOf(answer)).toEqual(new Uint8Array(photo));
            }
        });

        test('is refused when it is anything else, whatever type it says it is', async () => {
            const png = pngOf();
            const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
            const refused: Record<string, RequestInit['body']> = {
                svg: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><script>alert(1)</script></svg>',
                html: '<!doctype html><script>alert(1)</script>',
                gif,
                empty: '',
                'only a header': png.slice(0, 40),
                'cut short': png.slice(0, png.length - 30),
                'a signature and a page': new Uint8Array(Buffer.concat([png.slice(0, 8), Buffer.from('<script>alert(1)</script>')])),
            };
            for (const [what, photo] of Object.entries(refused)) {
                const answer = await setPhoto(ana, photo);
                expect(answer.status, what).toBe(400);
                expect((await json(answer)).error).toMatchObject({ code: 'validation', fields: { photo: expect.any(String) } });
            }
            expect((await photoOf(ana, ana)).status).toBe(404);
        });

        test('is 256 by 256', async () => {
            for (const [width, height] of [
                [255, 256],
                [256, 257],
                [128, 512],
                [1, 1],
                [6000, 6000],
            ]) {
                const answer = await setPhoto(ana, pngOf({ width, height }));
                expect(answer.status, `${width}x${height}`).toBe(400);
                expect((await json(answer)).error.fields.photo).toContain('256');
            }
            expect((await photoOf(ana, ana)).status).toBe(404);
        });

        test('has 200 KB at most', async () => {
            const largest = pngOf({ size: LARGEST_PHOTO });
            expect(largest.length).toBe(LARGEST_PHOTO);
            expect((await setPhoto(ana, largest)).status).toBe(200);
            const { photoVersion } = await me(ana);

            const answer = await setPhoto(ana, pngOf({ size: LARGEST_PHOTO + 1 }));
            expect(answer.status).toBe(413);
            expect((await json(answer)).error.fields.photo).toContain('200 KB');
            expect((await me(ana)).photoVersion).toBe(photoVersion);
        });

        test('stops being read once it is too large', async () => {
            let sent = 0;
            const endless = new ReadableStream<Uint8Array>({
                pull(controller) {
                    sent += 64 * 1024;
                    controller.enqueue(new Uint8Array(64 * 1024));
                },
            });
            expect((await setPhoto(ana, endless)).status).toBe(413);
            expect(sent).toBeLessThan(1024 * 1024);

            const declared = await send(ana, 'PUT', '/profile/photo', pngOf(), { 'content-length': '999999999' });
            expect(declared.status).toBe(413);
        });

        test('a new one shows at once: the browser asks each time, and reads it again only when it changed', async () => {
            await setPhoto(ana, pngOf());
            const first = await photoOf(ana, ana);
            expect(first.headers.get('cache-control')).toBe('private, no-cache');
            const etag = first.headers.get('etag')!;
            const same = await photoOf(ana, ana, { 'if-none-match': etag });
            expect(same.status).toBe(304);
            expect(await same.text()).toBe('');

            const second = pngOf({ shade: 200 });
            const { photoVersion } = await me(ana);
            await setPhoto(ana, second);
            expect((await me(ana)).photoVersion).not.toBe(photoVersion);
            const changed = await photoOf(ana, ana, { 'if-none-match': etag });
            expect(changed.status).toBe(200);
            expect(await bytesOf(changed)).toEqual(second);
        });

        test('is not in /me nor in the lists, which only tell which one there is', async () => {
            expect((await me(ana)).photoVersion).toBeNull();
            await setPhoto(ana, pngOf());
            const { photoVersion } = await me(ana);
            expect(photoVersion).toMatch(/^[0-9a-f-]{36}$/);
            const { items } = await json(send(bia, 'GET', wsPath(workspaceId, '/members')));
            const member = (id: string) => items.find((m: { userId: string }) => m.userId === id);
            expect(member(ana)).toEqual({
                userId: ana,
                name: 'Ana Silva',
                email: `${ana}@example.com`,
                role: 'admin',
                status: 'active',
                createdAt: expect.any(String),
                photoVersion,
            });
            expect(member(bia).photoVersion).toBeNull();
        });

        test('can be removed, also when there is none', async () => {
            await setPhoto(ana, pngOf());
            for (let time = 0; time < 2; time++) {
                expect((await removePhoto(ana)).status).toBe(200);
                expect((await photoOf(ana, ana)).status).toBe(404);
                expect((await me(ana)).photoVersion).toBeNull();
            }
        });

        test("nobody sets or removes another's", async () => {
            await setPhoto(ana, pngOf());
            await setPhoto(bia, pngOf({ shade: 9 }));
            await removePhoto(bia);
            expect((await photoOf(ana, ana)).status).toBe(200);
            for (const path of [`/profile/photos/${ana}`, `/profile/photo?userId=${ana}`]) {
                await send(bia, 'PUT', path, pngOf({ shade: 77 }));
                await send(bia, 'DELETE', path);
            }
            expect(await bytesOf(await photoOf(ana, ana))).toEqual(pngOf());
        });

        test('is read by who shares a workspace with the user and by a server admin, and by nobody else', async () => {
            await setPhoto(ana, pngOf());
            const etag = (await photoOf(ana, ana)).headers.get('etag')!;
            const outsider = await insertUser(db);
            const admin = await insertUser(db, 'Root', true);
            expect((await photoOf(bia, ana)).status).toBe(200);
            expect((await photoOf(admin, ana)).status).toBe(200);

            const refused = await photoOf(outsider, ana, { 'if-none-match': etag });
            expect(refused.status).toBe(404);
            expect(await refused.json()).toEqual(await json(photoOf(outsider, crypto.randomUUID())));
            expect((await photoOf(ana, 'not-an-id')).status).toBe(404);

            await db.query('DELETE FROM workspace_members WHERE user_id = $1', [bia]);
            expect((await photoOf(bia, ana, { 'if-none-match': etag })).status).toBe(404);
        });
    });

    test('takes a session, and a change only from the editor', async () => {
        await setPhoto(ana, pngOf());
        const requests = [
            ['PATCH', '/profile', '{"name":"Eve"}'],
            ['PUT', '/profile/photo', pngOf({ shade: 5 })],
            ['DELETE', '/profile/photo', undefined],
        ] as const;
        const { cookie, origin } = await signedIn(db, ana);
        for (const [method, path, body] of requests) {
            expect((await app.request(path, { method, headers: { origin }, body })).status, path).toBe(401);
            const elsewhere = { cookie, origin: 'https://evil.example.com' };
            expect((await app.request(path, { method, headers: elsewhere, body })).status, path).toBe(403);
        }
        expect((await app.request(`/profile/photos/${ana}`)).status).toBe(401);
        expect((await me(ana)).name).toBe('Ana Silva');
        expect(await bytesOf(await photoOf(ana, ana))).toEqual(pngOf());
    });
});
