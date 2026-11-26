import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKickApi, toLiveStream, type KickApi, type KickStream } from '../src/providers/kick.js';

const lookup = async (api: KickApi, name: string) => (await api.getCategoriesByName([name])).get(name);

const kickStream = (overrides: Partial<KickStream> = {}): KickStream => ({
  id: '3f0c6b1e-0000-4000-8000-000000000001',
  broadcaster_user: { id: 4242, username: 'yayinci', profile_picture: '' },
  category: { id: 1778, name: 'Indie Games', thumbnail: '' },
  channel: { slug: 'yayinci' },
  language_code: 'tr',
  started_at: '2026-10-16T08:30:00Z',
  thumbnail: 'https://images.kick.com/video_thumbnails/x.webp',
  title: 'Next Station is... ilk bakış',
  viewer_count: 17,
  ...overrides,
});

describe('toLiveStream (Kick)', () => {
  it('maps v2 livestream fields to the core contract', () => {
    expect(toLiveStream(kickStream())).toEqual({
      platform: 'kick',
      streamId: '3f0c6b1e-0000-4000-8000-000000000001',
      channelId: '4242',
      channelName: 'yayinci',
      channelUrl: 'https://kick.com/yayinci',
      title: 'Next Station is... ilk bakış',
      categoryName: 'Indie Games',
      language: 'tr',
      viewerCount: 17,
      startedAt: new Date('2026-10-16T08:30:00Z'),
      thumbnailUrl: 'https://images.kick.com/video_thumbnails/x.webp',
    });
  });

  it('tolerates empty optional fields and a malformed start time', () => {
    const s = toLiveStream(kickStream({ language_code: '', thumbnail: '', started_at: 'not a date' }));
    expect(s.language).toBeNull();
    expect(s.thumbnailUrl).toBeNull();
    expect(Number.isNaN(s.startedAt.getTime())).toBe(false);
  });
});

/** Stubs global fetch (used by @nekiro/kick-api) with a tiny fake of Kick's token + API hosts. */
function fakeKick(handlers: { api: (url: URL, token: string) => Response }) {
  let tokens = 0;
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === 'id.kick.com') {
      tokens++;
      return Response.json({ access_token: `tok${tokens}`, token_type: 'Bearer', expires_in: 3600 });
    }
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    requests.push(`${url.pathname}${url.search}`);
    return handlers.api(url, auth.replace('Bearer ', ''));
  });
  return { requests, tokenCount: () => tokens };
}

afterEach(() => vi.unstubAllGlobals());

const categoriesPage = (data: { id: number; name: string }[]) =>
  Response.json({ data: data.map((c) => ({ ...c, thumbnail: '', tags: [] })), message: 'OK', pagination: { next_cursor: '' } });

describe('createKickApi', () => {
  it('finds a category by exact (normalized) name via the v2 endpoint', async () => {
    const { requests } = fakeKick({
      api: () => categoriesPage([{ id: 99, name: 'Indie Games Showcase' }, { id: 1778, name: 'Indie Games' }]),
    });
    const api = createKickApi('id', 'secret');
    expect(await lookup(api, 'indie games')).toEqual({ id: '1778', name: 'Indie Games' });
    expect(requests[0]).toBe('/public/v2/categories?limit=25&name=indie+games');
  });

  it('returns null when no category name matches exactly', async () => {
    fakeKick({ api: () => categoriesPage([{ id: 99, name: 'Next Stop' }]) });
    expect(await lookup(createKickApi('id', 'secret'), 'Next Station is...')).toBeNull();
  });

  it('re-authenticates once with a fresh token after a 401', async () => {
    const kick = fakeKick({
      api: (_url, token) =>
        token === 'tok1'
          ? Response.json({ message: 'Unauthorized' }, { status: 401 })
          : categoriesPage([{ id: 1778, name: 'Indie Games' }]),
    });
    const api = createKickApi('id', 'secret');
    expect(await lookup(api, 'Indie Games')).toEqual({ id: '1778', name: 'Indie Games' });
    expect(kick.tokenCount()).toBe(2);
  });

  it('gives up after a second 401 (bad credentials surface as an error)', async () => {
    fakeKick({ api: () => Response.json({ message: 'Unauthorized' }, { status: 401 }) });
    await expect(lookup(createKickApi('id', 'secret'), 'Indie Games')).rejects.toThrow(/401/);
  });

  it('waits out Retry-After once on 429', async () => {
    let calls = 0;
    fakeKick({
      api: () =>
        ++calls === 1
          ? new Response('{"message":"Too Many Requests"}', { status: 429, headers: { 'Retry-After': '2' } })
          : categoriesPage([{ id: 1778, name: 'Indie Games' }]),
    });
    const sleep = vi.fn(async () => {});
    await lookup(createKickApi('id', 'secret', sleep), 'Indie Games');
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(calls).toBe(2);
  });

  it('requests one max-size page of a category and passes the cursor through', async () => {
    const { requests } = fakeKick({
      api: (url) =>
        Response.json({
          data: [kickStream()],
          message: 'OK',
          pagination: { next_cursor: url.searchParams.has('cursor') ? '' : 'abcd' },
        }),
    });
    const api = createKickApi('id', 'secret');
    const first = await api.getLiveStreams('1778');
    const second = await api.getLiveStreams('1778', first.cursor);

    expect(first.cursor).toBe('abcd');
    expect(second.cursor).toBeUndefined();
    expect(requests).toEqual([
      '/public/v2/livestreams?category_id=1778&limit=1000',
      '/public/v2/livestreams?category_id=1778&limit=1000&cursor=abcd',
    ]);
  });
});
