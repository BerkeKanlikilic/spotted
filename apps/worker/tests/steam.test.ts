import { describe, expect, it } from 'vitest';
import { keywordsFor, parseMode, resolveSteamGame } from '../src/admin/games.js';
import { parseSteamDate, SteamRateLimitError, SteamStore, type SteamCacheStore } from '@spotted/core/steam/store';

function memoryCache(): SteamCacheStore & { entries: Map<string, { data: unknown; fetchedAt: Date }> } {
  const entries = new Map<string, { data: unknown; fetchedAt: Date }>();
  return {
    entries,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, data) => {
      entries.set(key, { data, fetchedAt: new Date(0) });
    },
  };
}

const appdetails = (appId: number, data: Record<string, unknown> | null) =>
  Response.json({ [appId]: data ? { success: true, data: { steam_appid: appId, ...data } } : { success: false } });

/** Fake Steam: routes by path, records requested URLs and the delays it was asked to sleep. */
function fakeSteam(handler: (url: URL) => Response) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const steam = new SteamStore({
    cache: memoryCache(),
    fetch: (async (input: string | URL) => {
      const url = new URL(String(input));
      urls.push(`${url.pathname}${url.search}`);
      return handler(url);
    }) as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(Math.max(0, ms));
      clock += Math.max(0, ms);
    },
    now: () => clock,
  });
  return { steam, urls, sleeps };
}

describe('SteamStore', () => {
  it('maps appdetails, spaces requests 1.6s apart and serves repeats from the cache', async () => {
    const { steam, urls, sleeps } = fakeSteam((url) =>
      appdetails(Number(url.searchParams.get('appids')), {
        type: 'game',
        name: 'Next Station is...',
        genres: [{ id: '23', description: 'Indie' }],
        release_date: { coming_soon: true, date: 'Q4 2026' },
      }),
    );

    expect(await steam.appDetails(4915690)).toEqual({
      appId: 4915690,
      name: 'Next Station is...',
      type: 'game',
      genres: ['Indie'],
      comingSoon: true,
      releaseDate: 'Q4 2026',
      fullGame: null,
      headerImage: null,
    });
    await steam.appDetails(4915690);
    await steam.appDetails(42);

    expect(urls).toEqual([
      '/api/appdetails?appids=4915690&l=english&cc=us',
      '/api/appdetails?appids=42&l=english&cc=us',
    ]);
    expect(sleeps).toEqual([0, 1600]);
    expect(steam.requests).toBe(2);
  });

  it('caches "no such app" too', async () => {
    const { steam, urls } = fakeSteam(() => appdetails(1, null));
    expect(await steam.appDetails(1)).toBeNull();
    expect(await steam.appDetails(1)).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it('returns app search results only', async () => {
    const { steam, urls } = fakeSteam(() =>
      Response.json({
        total: 2,
        items: [
          { type: 'app', name: 'Lethal Company', id: 1966720 },
          { type: 'sub', name: 'Lethal Company Bundle', id: 9 },
        ],
      }),
    );
    expect(await steam.search('Lethal Company')).toEqual([{ appId: 1966720, name: 'Lethal Company', type: 'app' }]);
    expect(urls).toEqual(['/api/storesearch/?term=Lethal%20Company&l=english&cc=us']);
  });

  it('turns HTTP 429 into a clear rate-limit error', async () => {
    const { steam } = fakeSteam(() => new Response('', { status: 429 }));
    await expect(steam.appDetails(1)).rejects.toBeInstanceOf(SteamRateLimitError);
  });
});

describe('parseSteamDate', () => {
  it.each([
    ['16 Oct, 2026', '2026-10-16'],
    ['Oct 16, 2026', '2026-10-16'],
    ['3 Sept, 2025', '2025-09-03'],
    ['October 2026', '2026-10-01'],
  ])('%j → %s', (text, iso) => {
    expect(parseSteamDate(text)?.toISOString().slice(0, 10)).toBe(iso);
  });

  it.each(['Q4 2026', 'Coming soon', '2026', 'To be announced', '', null])('%j → null', (text) => {
    expect(parseSteamDate(text)).toBeNull();
  });
});

describe('game CLI helpers', () => {
  it('tracks the full game when given a demo app id, with ™ stripped', async () => {
    const { steam } = fakeSteam(() =>
      appdetails(5340420, { type: 'demo', name: 'Some Game™ Demo', fullgame: { appid: '4915690', name: 'Some Game™' } }),
    );
    expect(await resolveSteamGame(steam, 5340420)).toEqual({
      steamAppId: 4915690,
      name: 'Some Game',
      headerImage: null,
      note: 'app 5340420 is the demo of "Some Game™"; tracking the full game (4915690)',
    });
  });

  it('fails clearly for unknown apps', async () => {
    const { steam } = fakeSteam(() => appdetails(1, null));
    await expect(resolveSteamGame(steam, 1)).rejects.toThrow(/Steam has no app 1/);
  });

  it('derives keywords unless --keywords is given', () => {
    expect(keywordsFor('Lethal Company', undefined)).toEqual(['Lethal Company']);
    expect(keywordsFor('Lethal Company', ' lethal company , lethalcompany ')).toEqual(['lethal company', 'lethalcompany']);
    expect(() => keywordsFor('X', ' , ')).toThrow(/empty/);
  });

  it('defaults --mode to observe and rejects anything else', () => {
    expect(parseMode(undefined)).toBe('observe');
    expect(parseMode('alert')).toBe('alert');
    expect(() => parseMode('loud')).toThrow(/alert" or "observe/);
  });
});
