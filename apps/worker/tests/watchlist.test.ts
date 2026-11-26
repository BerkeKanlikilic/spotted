import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from '@spotted/core/lib/csv';
import { parseSuggestionRows, SUGGESTION_COLUMNS, suggestionRow, suggestWatchlist, type TopGamesSource } from '../src/admin/watchlist.js';
import type { SteamApp, SteamSearchItem } from '@spotted/core/steam/store';

describe('csv', () => {
  it('round-trips quotes, commas and semicolons', () => {
    const rows = [['Five Nights at Freddy\'s: "Mimic", Deluxe', '1', 'a; b']];
    const parsed = parseCsv(toCsv(['name', 'id', 'genres'], rows));
    expect(parsed).toEqual([{ name: 'Five Nights at Freddy\'s: "Mimic", Deluxe', id: '1', genres: 'a; b' }]);
  });

  it('reads what Excel writes back in Turkish locale (BOM, CRLF, semicolons)', () => {
    const text = '﻿name;steamAppId;genres\r\nPEAK;3527290;"Indie, Adventure"\r\n\r\nR.E.P.O.;3241660;Indie\r\n';
    expect(parseCsv(text)).toEqual([
      { name: 'PEAK', steamAppId: '3527290', genres: 'Indie, Adventure' },
      { name: 'R.E.P.O.', steamAppId: '3241660', genres: 'Indie' },
    ]);
  });
});

/** Top games as pages of 100 with ranks encoded in the names. */
function fakeTopGames(total: number): TopGamesSource & { calls: number } {
  const source = {
    calls: 0,
    getTopGames: async (cursor?: string) => {
      source.calls++;
      const start = Number(cursor ?? 0);
      const games = Array.from({ length: Math.min(100, total - start) }, (_, i) => ({
        id: `tw${start + i + 1}`,
        name: `Game ${start + i + 1}`,
      }));
      const next = start + 100 < total ? String(start + 100) : undefined;
      return { games, ...(next && { cursor: next }) };
    },
  };
  return source;
}

const app = (appId: number, overrides: Partial<SteamApp> = {}): SteamApp => ({
  appId,
  name: `Game ${appId}`,
  type: 'game',
  genres: ['Indie', 'Action'],
  headerImage: null,
  comingSoon: false,
  releaseDate: '1 Mar, 2026',
  fullGame: null,
  ...overrides,
});

describe('suggestWatchlist', () => {
  it('skips the biggest categories and keeps confident, recent indie games only', async () => {
    const steamApps: Record<number, SteamApp> = {
      301: app(301), // kept
      302: app(302, { genres: ['Action'] }), // not indie
      303: app(303, { releaseDate: '1 Mar, 2020' }), // too old
      304: app(304, { comingSoon: true, releaseDate: 'Q4 2026' }), // not released
      305: app(305, { type: 'dlc' }),
      307: app(307), // already tracked
    };
    const searches: string[] = [];
    const result = await suggestWatchlist({
      twitch: fakeTopGames(310),
      steam: {
        search: async (term): Promise<SteamSearchItem[]> => {
          searches.push(term);
          const rank = Number(term.split(' ')[1]);
          if (rank === 306) return [{ appId: 999, name: 'Game 306: Remastered', type: 'app' }]; // not exact
          return [{ appId: rank, name: `GAME ${rank}`, type: 'app' }];
        },
        appDetails: async (appId) => steamApps[appId] ?? null,
      },
      skip: 300,
      pages: 1,
      months: 24,
      tracked: new Set([307]),
      now: new Date('2026-10-16T00:00:00Z'),
    });

    expect(searches[0]).toBe('Game 301'); // ranks 1–300 never looked up
    expect(result.examined).toBe(10);
    expect(result.suggestions).toEqual([
      {
        name: 'Game 301',
        steamAppId: 301,
        twitchCategoryId: 'tw301',
        releaseDate: '2026-03-01',
        genres: ['Indie', 'Action'],
        matchConfidence: 'exact',
        twitchRank: 301,
      },
    ]);
    expect(result.rejected).toEqual({
      'no-steam-match': 1,
      'not-a-game': 4, // 305 (dlc) and 308–310 (unknown to Steam)
      'not-indie': 1,
      'not-recent': 2,
      'already-tracked': 1,
    });
  });

  it('caps the pages examined after the skipped ones', async () => {
    const twitch = fakeTopGames(10_000);
    const result = await suggestWatchlist({
      twitch,
      steam: { search: async () => [], appDetails: async () => null },
      skip: 300,
      pages: 2,
      months: 24,
      tracked: new Set(),
      now: new Date(),
    });
    expect(twitch.calls).toBe(5);
    expect(result.examined).toBe(200);
  });
});

describe('import rows', () => {
  it('round-trips suggestion rows and reports invalid ones by line', () => {
    const csv = toCsv(SUGGESTION_COLUMNS, [
      suggestionRow({
        name: 'PEAK',
        steamAppId: 3527290,
        twitchCategoryId: '1081998272',
        releaseDate: '2025-06-16',
        genres: ['Indie', 'Adventure'],
        matchConfidence: 'exact',
        twitchRank: 312,
      }),
      ['Broken row', 'not-a-number', '', '', '', '', ''],
    ]);
    expect(parseSuggestionRows(parseCsv(csv))).toEqual({
      rows: [{ line: 2, name: 'PEAK', steamAppId: 3527290, twitchCategoryId: '1081998272', keywords: ['PEAK'], mode: 'observe' }],
      errors: ['line 3: needs a name and a numeric steamAppId'],
    });
  });

  it('takes optional keywords and mode columns', () => {
    const csv = 'name,steamAppId,keywords,mode\nSome Game,42,some game; somegame,alert\nOther,43,,loud\n';
    expect(parseSuggestionRows(parseCsv(csv))).toEqual({
      rows: [{ line: 2, name: 'Some Game', steamAppId: 42, twitchCategoryId: null, keywords: ['some game', 'somegame'], mode: 'alert' }],
      errors: ['line 3: mode must be alert or observe'],
    });
  });
});
