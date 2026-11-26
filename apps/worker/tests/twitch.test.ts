import { describe, expect, it } from 'vitest';
import { logger } from '@spotted/core/lib/logger';
import type { ScanGame } from '@spotted/core/types';
import type { Category } from '../src/providers/category-cache.js';
import { toLiveStream, TwitchProvider, type TwitchApi, type TwitchStream } from '../src/providers/twitch.js';

const DEMOS: Category = { id: '66082', name: 'Games + Demos' };

const twitchStream = (id: string, overrides: Partial<TwitchStream> = {}): TwitchStream => ({
  id,
  userId: `u-${id}`,
  userName: `user_${id}`,
  userDisplayName: `User${id}`,
  gameName: 'Games + Demos',
  title: `stream ${id}`,
  viewers: 5,
  startDate: new Date('2026-10-16T08:00:00Z'),
  language: 'tr',
  thumbnailUrl: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${id}-{width}x{height}.jpg`,
  ...overrides,
});

const game = (id: string, overrides: Partial<ScanGame> = {}): ScanGame => ({
  id,
  name: `Game ${id}`,
  alert: false,
  categoryId: null,
  resolveCategory: false,
  ...overrides,
});

/** Fake Helix API: categories by name, pages per category id (cursor = next page index). */
function fakeApi(categories: Record<string, Category>, pages: Record<string, TwitchStream[][]>) {
  const calls = { lookups: [] as string[][], pages: [] as string[] };
  const api: TwitchApi = {
    namesPerLookup: 100,
    verifyAuth: async () => {},
    getCategoriesByName: async (names) => {
      calls.lookups.push(names);
      return new Map(names.map((n) => [n, categories[n] ?? null]));
    },
    getLiveStreams: async (categoryId, after) => {
      calls.pages.push(`${categoryId}@${after ?? 0}`);
      const all = pages[categoryId] ?? [];
      const index = Number(after ?? 0);
      // Like Helix, a cursor comes back even after the last real page.
      return { streams: all[index] ?? [], cursor: String(index + 1) };
    },
  };
  return { api, calls };
}

const provider = (api: TwitchApi, extra: Partial<ConstructorParameters<typeof TwitchProvider>[0]> = {}) =>
  new TwitchProvider({ api, fallbackCategories: ['Games + Demos'], pageCap: 5, requestBudget: 100, logger, ...extra });

const ids = (streams: { streamId: string }[] | undefined) => (streams ?? []).map((s) => s.streamId);

describe('CategoryProvider (via TwitchProvider)', () => {
  it('fetches the fallback category once per cycle, for all games', async () => {
    const { api, calls } = fakeApi({ 'Games + Demos': DEMOS }, { '66082': [[twitchStream('a')]] });
    const p = provider(api);
    await p.init();
    const scan = await p.scan([game('1'), game('2'), game('3')]);

    expect(ids(scan.fallback)).toEqual(['a']);
    expect(calls.pages).toEqual(['66082@0', '66082@1']); // Helix hands out a cursor to an empty page
    expect(scan.requests).toBe(2); // the fallback lookup happened in init()
  });

  it('looks up missing categories in one batched request and scans them the same cycle', async () => {
    const own: Category = { id: '999', name: 'Game 1' };
    const { api, calls } = fakeApi(
      { 'Games + Demos': DEMOS, 'Game 1': own },
      { '999': [[twitchStream('x', { gameName: 'Game 1' })]] },
    );
    const scan = await provider(api, { fallbackCategories: [] }).scan([
      game('1', { resolveCategory: true }),
      game('2', { resolveCategory: true }),
      game('3', { resolveCategory: false }),
    ]);

    expect(calls.lookups).toEqual([['Game 1', 'Game 2']]);
    expect(scan.resolved).toEqual(new Map([['1', '999'], ['2', null]]));
    expect(ids(scan.own.get('1'))).toEqual(['x']);
    expect(scan.own.has('2')).toBe(false);
  });

  it('scans known categories once each, even when two games share one', async () => {
    const { api, calls } = fakeApi({}, { '7': [[twitchStream('s1')]] });
    const scan = await provider(api, { fallbackCategories: [] }).scan([
      game('1', { categoryId: '7' }),
      game('2', { categoryId: '7' }),
    ]);
    expect(calls.pages).toEqual(['7@0', '7@1']);
    expect(ids(scan.own.get('1'))).toEqual(['s1']);
    expect(ids(scan.own.get('2'))).toEqual(['s1']);
  });

  it('keeps paging past short pages until an empty one (Helix returns short pages mid-list)', async () => {
    const { api, calls } = fakeApi(
      { 'Games + Demos': DEMOS },
      { '66082': [[twitchStream('a'), twitchStream('b')], [twitchStream('c')]] },
    );
    const scan = await provider(api).scan([]);
    expect(calls.pages).toEqual(['66082@0', '66082@1', '66082@2']);
    expect(ids(scan.fallback)).toEqual(['a', 'b', 'c']);
  });

  it('stops paginating at the page cap and de-duplicates streams seen twice while paging', async () => {
    const full = (i: number) => [twitchStream(`p${i}`), twitchStream('dup')];
    const { api, calls } = fakeApi({ 'Games + Demos': DEMOS }, { '66082': Array.from({ length: 10 }, (_, i) => full(i)) });
    const scan = await provider(api, { pageCap: 3 }).scan([]);

    expect(calls.pages).toEqual(['66082@0', '66082@1', '66082@2']);
    expect(ids(scan.fallback).sort()).toEqual(['dup', 'p0', 'p1', 'p2']);
  });

  it('when the budget runs short, skips the deepest fallback pages first', async () => {
    const full = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => [twitchStream(`${prefix}${i}a`), twitchStream(`${prefix}${i}b`)]);
    const { api, calls } = fakeApi(
      { 'Games + Demos': DEMOS },
      { '66082': full('f', 5), alertCat: full('a', 2), observeCat: full('o', 2) },
    );
    const p = provider(api, { requestBudget: 6 });
    await p.init();
    const scan = await p.scan([
      game('obs', { categoryId: 'observeCat' }),
      game('alert', { categoryId: 'alertCat', alert: true }),
    ]);

    expect(calls.pages).toEqual([
      'alertCat@0', 'alertCat@1', 'alertCat@2', // alert game's category, fully
      '66082@0', // first fallback page
      'observeCat@0', 'observeCat@1', // observe games' categories; budget is now spent
    ]);
    expect(scan.requests).toBe(6);
    expect(ids(scan.fallback)).toEqual(['f0a', 'f0b']);
  });

  it('caches fallback category lookups and re-resolves them after the TTL', async () => {
    let now = 0;
    const { api, calls } = fakeApi({ 'Games + Demos': DEMOS }, {});
    const p = provider(api, { now: () => now, categoryTtlMs: 1000 });

    await p.scan([]);
    await p.scan([]);
    expect(calls.lookups).toEqual([['Games + Demos']]);

    now = 1000;
    await p.scan([]);
    expect(calls.lookups).toHaveLength(2);
  });

  it('propagates API errors so the poller can skip this provider', async () => {
    const { api } = fakeApi({ 'Games + Demos': DEMOS }, {});
    api.getLiveStreams = async () => {
      throw new Error('HTTP 503');
    };
    await expect(provider(api).scan([])).rejects.toThrow('HTTP 503');
  });
});

describe('toLiveStream', () => {
  it('maps Helix fields to the core contract', () => {
    expect(toLiveStream(twitchStream('42', { gameName: '', language: '' }))).toEqual({
      platform: 'twitch',
      streamId: '42',
      channelId: 'u-42',
      channelName: 'User42',
      channelUrl: 'https://www.twitch.tv/user_42',
      title: 'stream 42',
      categoryName: null,
      language: null,
      viewerCount: 5,
      startedAt: new Date('2026-10-16T08:00:00Z'),
      thumbnailUrl: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_42-640x360.jpg',
    });
  });
});
