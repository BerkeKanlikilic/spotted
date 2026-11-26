import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { logger } from '@spotted/core/lib/logger';
import { addGame } from '@spotted/core/storage/games';
import type { CategoryNotice } from '../src/core/poller.js';
import type { TwitchCatalog, TwitchGame } from '../src/providers/twitch.js';
import { createIgdbApi, type IgdbGame } from '@spotted/core/readiness/igdb';
import { ReadinessMonitor } from '../src/readiness/monitor.js';
import { checkReadiness, describeReadiness, type ReadinessApis, type ReadinessGame } from '@spotted/core/readiness/readiness';
import { categoryNoticeText } from '../src/readiness/setup.js';
import { createReadinessStore } from '../src/storage/readiness.js';

/** Fake Twitch catalog + IGDB + Kick; `calls` counts lookups. */
function fakeApis() {
  const state = {
    twitch: [] as TwitchGame[],
    igdb: new Map<number, IgdbGame>(),
    kick: new Map<string, { id: string; name: string }>(),
    calls: 0,
    fail: null as Error | null,
  };
  const twitch: TwitchCatalog = {
    byIds: async (ids) => (state.calls++, state.twitch.filter((g) => ids.includes(g.id))),
    byNames: async (names) => (state.calls++, state.twitch.filter((g) => names.includes(g.name))),
    byIgdbIds: async (ids) => (state.calls++, state.twitch.filter((g) => g.igdbId !== null && ids.includes(g.igdbId))),
  };
  const apis: ReadinessApis = {
    twitch,
    igdb: {
      gameBySteamAppId: async (appId) => {
        state.calls++;
        if (state.fail) throw state.fail;
        return state.igdb.get(appId) ?? null;
      },
    },
    kick: { getCategoriesByName: async (names) => (state.calls++, new Map(names.map((n) => [n, state.kick.get(n) ?? null]))) },
  };
  return { state, apis };
}

const GAME: ReadinessGame = { name: 'Next Station is...', steamAppId: 4915690, igdbId: null, twitchCategoryId: null, kickCategoryId: null };
const NSI_IGDB = { id: 422188, name: 'Next Station is...', url: 'https://www.igdb.com/games/next-station-is-dot-dot-dot' };

describe('checkReadiness', () => {
  it('finds a categorized game on IGDB and Twitch, explains the missing Kick category', async () => {
    const { state, apis } = fakeApis();
    state.igdb.set(4915690, NSI_IGDB);
    state.twitch = [{ id: '2129220622', name: 'Next Station is...', igdbId: '422188' }];
    const r = await checkReadiness({ ...GAME, twitchCategoryId: '2129220622' }, apis);

    expect(r).toEqual({
      igdb: { status: 'found', ...NSI_IGDB },
      twitch: { status: 'found', id: '2129220622', name: 'Next Station is...', via: 'known' },
      kick: { status: 'missing' },
    });
    const text = describeReadiness(GAME, r).join('\n');
    expect(text).toContain('✅ Twitch: category "Next Station is..." (2129220622)');
    expect(text).toContain('❌ Kick: no category yet');
    expect(text).toContain('Kick: email support@kick.com');
    expect(text).not.toContain('IGDB: sign in');
  });

  it('finds a Twitch category by IGDB id when the names differ', async () => {
    const { state, apis } = fakeApis();
    state.igdb.set(4915690, NSI_IGDB);
    state.twitch = [{ id: '77', name: 'Next Station Is…', igdbId: '422188' }];
    expect((await checkReadiness(GAME, apis)).twitch).toEqual({ status: 'found', id: '77', name: 'Next Station Is…', via: 'igdb' });
  });

  it('explains how to get onto IGDB when nothing exists yet', async () => {
    const { apis } = fakeApis();
    const r = await checkReadiness(GAME, apis);
    expect(r).toMatchObject({ igdb: { status: 'missing' }, twitch: { status: 'missing' }, kick: { status: 'missing' } });
    const text = describeReadiness(GAME, r).join('\n');
    expect(text).toContain('Games → Add Game (https://www.igdb.com/games/new)');
    expect(text).toContain('the category appears once the game is on IGDB');
  });

  it('keeps a known Twitch category when the lookup fails', async () => {
    const twitch = { byIds: async () => { throw new Error('invalid client secret'); } } as unknown as TwitchCatalog;
    const r = await checkReadiness({ ...GAME, twitchCategoryId: '2129220622' }, { twitch });
    expect(r.twitch).toEqual({ status: 'found', id: '2129220622', name: GAME.name, via: 'known' });
  });

  it('reports failed or impossible lookups as unknown instead of throwing', async () => {
    const { state, apis } = fakeApis();
    state.fail = new Error('IGDB returned HTTP 503');
    const r = await checkReadiness({ ...GAME, steamAppId: 4915690 }, { ...apis, kick: undefined });
    expect(r.igdb).toEqual({ status: 'unknown', reason: 'IGDB returned HTTP 503' });
    expect(r.kick).toEqual({ status: 'unknown', reason: 'no Kick credentials' });
    expect((await checkReadiness({ ...GAME, steamAppId: null }, apis)).igdb).toMatchObject({ status: 'unknown' });
    expect(describeReadiness(GAME, r).join('\n')).toContain('❔ IGDB: not checked (IGDB returned HTTP 503)');
  });
});

describe('IGDB client', () => {
  it('queries external_games by Steam uid with the Twitch app token, retrying once on 401', async () => {
    const requests: { headers: Record<string, string>; body: string }[] = [];
    const tokens: boolean[] = [];
    let status = 401;
    const igdb = createIgdbApi({
      clientId: 'cid',
      token: async (forceNew) => (tokens.push(Boolean(forceNew)), forceNew ? 'fresh' : 'stale'),
      fetch: async (_url, init) => {
        requests.push({ headers: init?.headers as Record<string, string>, body: String(init?.body) });
        const res = new Response(JSON.stringify([{ uid: '4915690', game: { id: 422188, name: 'Next Station is...', url: 'u' } }]), { status });
        status = 200;
        return res;
      },
    });
    expect(await igdb.gameBySteamAppId(4915690)).toEqual({ id: 422188, name: 'Next Station is...', url: 'u' });
    expect(tokens).toEqual([false, true]);
    expect(requests[1]).toMatchObject({ headers: { 'Client-ID': 'cid', Authorization: 'Bearer fresh' } });
    expect(requests[1]?.body).toContain('where external_game_source = 1 & uid = "4915690"');
  });
});

const t = useTestDb();

describe('daily readiness re-check', () => {
  it('stores a category when it appears, announces it once, and only re-checks daily', async () => {
    const { game } = await addGame(t.db, { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }, 'default');
    await addGame(t.db, { steamAppId: 1, name: 'Done', keywords: ['done'], mode: 'observe', twitchCategoryId: '1' }, 'research');
    await t.db.game.updateMany({ where: { steamAppId: 1 }, data: { kickCategoryId: '2', igdbId: 3 } }); // complete: never due
    const { state, apis } = fakeApis();
    const notices: CategoryNotice[] = [];
    let clock = new Date('2026-10-17T10:00:00Z');
    const monitor = new ReadinessMonitor({
      store: createReadinessStore(t.db),
      apis,
      platforms: ['twitch', 'kick'],
      onCategoryAppeared: async (n) => void notices.push(n),
      logger,
      now: () => clock,
    });

    await monitor.tick(); // day 1: nothing exists anywhere
    expect(state.calls).toBe(3); // IGDB, Twitch by name, Kick — only for the incomplete game
    expect(await t.db.game.findUnique({ where: { id: game.id } })).toMatchObject({ readinessCheckedAt: clock, twitchCategoryId: null });

    clock = new Date('2026-10-17T16:00:00Z');
    await monitor.tick(); // not due yet
    expect(state.calls).toBe(3);

    state.igdb.set(4915690, NSI_IGDB);
    state.twitch = [{ id: '2129220622', name: 'Next Station is...', igdbId: '422188' }];
    clock = new Date('2026-10-18T10:00:00Z');
    await monitor.tick(); // day 2: IGDB entry + Twitch category appeared
    expect(await t.db.game.findUnique({ where: { id: game.id } })).toMatchObject({ igdbId: 422188, twitchCategoryId: '2129220622' });
    expect(notices).toEqual([
      {
        game: { id: game.id, name: 'Next Station is...', mode: 'alert' },
        platform: 'twitch',
        categoryId: '2129220622',
        categoryName: 'Next Station is...',
        stillMissing: ['kick'],
      },
    ]);

    clock = new Date('2026-10-19T10:00:00Z');
    await monitor.tick(); // day 3: still missing on Kick → checked again, nothing new to announce
    expect(notices).toHaveLength(1);
    expect(categoryNoticeText(notices[0]!)).toBe(
      '🎉 **Next Station is...** now has a Twitch category (“Next Station is...”). Every stream in it is tracked from now on, whatever its title. Kick still has no category, so there it is found by title only.',
    );
    expect(categoryNoticeText(notices[0]!, 'tr')).toBe(
      '🎉 Yeni kategori! Oyun: **Next Station is...** • Platform: Twitch (“Next Station is...”). Bundan sonra içindeki her yayın, başlığı ne olursa olsun takip edilir. Henüz kategorisi olmayan platformlar: Kick. Oralarda yayınlar yalnızca başlıktan bulunur.',
    );
  });

  it('keeps going when a notice fails', async () => {
    await addGame(t.db, { steamAppId: 4915690, name: 'Next Station is...', keywords: ['x'], mode: 'alert' }, 'default');
    await t.db.game.updateMany({ data: { readinessCheckedAt: new Date('2026-10-01T00:00:00Z') } });
    const { state, apis } = fakeApis();
    state.twitch = [{ id: '9', name: 'Next Station is...', igdbId: null }];
    const monitor = new ReadinessMonitor({
      store: createReadinessStore(t.db),
      apis,
      platforms: ['twitch', 'kick'],
      onCategoryAppeared: async () => {
        throw new Error('Discord webhook unreachable: ECONNRESET');
      },
      logger,
      now: () => new Date('2026-10-17T10:00:00Z'),
    });
    await expect(monitor.tick()).resolves.toBeUndefined();
    expect((await t.db.game.findFirst())?.twitchCategoryId).toBe('9');
  });
});
