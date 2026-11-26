import { describe, expect, it } from 'vitest';
import { Prisma } from '@spotted/db';
import { useTestDb } from '@spotted/db/testing';
import {
  addGame,
  AmbiguousGameError,
  editWordList,
  findGame,
  findTracker,
  GameExistsError,
  listActiveGames,
  PlanLimitError,
  saveCategories,
  setTrackerActive,
  updateGameSettings,
} from '@spotted/core/storage/games';
import type { LiveStream } from '@spotted/core/types';
import { recordSighting } from '../src/storage/sightings.js';

const GAME_DEF = {
  steamAppId: 4915690,
  name: 'Next Station is...',
  keywords: ['next station is'],
  mode: 'alert' as const,
};
const TITLE = { source: 'title', titleMatches: true } as const;

const stream = (overrides: Partial<LiveStream> = {}): LiveStream => ({
  platform: 'twitch',
  streamId: 'stream-1',
  channelId: 'chan-1',
  channelName: 'Streamer',
  channelUrl: 'https://www.twitch.tv/streamer',
  title: 'Next Station is... demo',
  categoryName: 'Games + Demos',
  language: 'tr',
  viewerCount: 7,
  startedAt: new Date('2026-10-16T09:00:00Z'),
  thumbnailUrl: 'https://example.com/t.jpg',
  ...overrides,
});

const t = useTestDb();

const track = (workspaceId = 'default') => addGame(t.db, { ...GAME_DEF, keywords: [...GAME_DEF.keywords] }, workspaceId);

describe('recordSighting', () => {
  it('inserts once per (platform, streamId, game); repeats are not new', async () => {
    const game = await track();
    const first = await recordSighting(t.db, game.gameId, stream(), TITLE);
    const again = await recordSighting(t.db, game.gameId, stream({ viewerCount: 50 }), TITLE);
    expect(first.isNew).toBe(true);
    expect(again).toEqual({ id: first.id, isNew: false, creatorId: first.creatorId });
    expect(await t.db.sighting.count()).toBe(1);
  });

  it('stores match source, title-match flag, language and first viewer count as peak', async () => {
    const game = await track();
    await recordSighting(t.db, game.gameId, stream(), { source: 'category', titleMatches: false });
    expect(await t.db.sighting.findFirst()).toMatchObject({
      matchSource: 'category',
      titleMatches: false,
      language: 'tr',
      viewerCount: 7,
      peakViewers: 7,
    });
  });

  it('treats losing an insert race to another worker as a re-sight (deploys overlap briefly)', async () => {
    const game = await track();
    // The "other worker" inserts the row first, then our insert fails on the unique key. (Simulated:
    // PGlite's socket server drops the connection after a real SQL error.)
    let raced = false;
    const sighting = new Proxy(t.db.sighting, {
      get(target, prop) {
        if (prop === 'create' && !raced) {
          return async (args: Parameters<typeof target.create>[0]) => {
            raced = true;
            await target.create(args);
            throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const racing = new Proxy(t.db, { get: (target, prop) => (prop === 'sighting' ? sighting : Reflect.get(target, prop)) });

    expect(await recordSighting(racing, game.gameId, stream(), TITLE)).toMatchObject({ isNew: false });
    expect(await t.db.sighting.count()).toBe(1);
  });

  it('treats the same stream id on another platform as a different sighting', async () => {
    const game = await track();
    await recordSighting(t.db, game.gameId, stream(), TITLE);
    const kick = await recordSighting(t.db, game.gameId, stream({ platform: 'kick', channelId: 'k1' }), TITLE);
    expect(kick.isNew).toBe(true);
  });

  it('keeps every distinct title a stream has had, in order', async () => {
    const game = await track();
    const at = (minute: number) => new Date(Date.UTC(2026, 9, 16, 10, minute));
    await recordSighting(t.db, game.gameId, stream({ title: 'chill' }), TITLE, at(0));
    await recordSighting(t.db, game.gameId, stream({ title: 'chill' }), TITLE, at(1)); // unchanged: no write
    await recordSighting(t.db, game.gameId, stream({ title: 'Next Station is... finally' }), TITLE, at(2));
    await recordSighting(t.db, game.gameId, stream({ title: 'chill' }), TITLE, at(3));
    expect(await t.db.sighting.findFirst()).toMatchObject({
      title: 'chill', // as first seen
      titles: ['chill', 'Next Station is... finally'],
      lastSeenAt: at(2),
    });
  });

  it('upserts the creator and keeps one row per channel across streams', async () => {
    const game = await track();
    await recordSighting(t.db, game.gameId, stream(), TITLE);
    await recordSighting(t.db, game.gameId, stream({ streamId: 'stream-2', channelName: 'Renamed' }), TITLE);
    const creators = await t.db.creator.findMany();
    expect(creators).toHaveLength(1);
    expect(creators[0]?.displayName).toBe('Renamed');
  });
});


describe('games and trackers', () => {
  it('polls a game once with every active tracker, and maps category columns to platforms', async () => {
    const nsi = await track();
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    const other = await track('ws-b');
    const peak = await addGame(t.db, { steamAppId: 3527290, name: 'PEAK', keywords: ['peak'], mode: 'observe', twitchCategoryId: '1' }, 'research');
    await saveCategories(t.db, nsi.gameId, { twitch: '2129220622', kick: null }, new Date('2026-10-16T10:00:00Z'));
    await setTrackerActive(t.db, peak.id, false);

    expect(other.gameId).toBe(nsi.gameId); // one global game per Steam app
    expect(await t.db.game.count()).toBe(2);
    const policy = { autoApproveCategoryMatches: true, minViewers: 0 };
    const tracker = (id: string, workspaceId: string) => ({ id, workspaceId, mode: 'alert', keywords: ['next station is'], aliases: [], rejectWords: [], policy });
    expect(await listActiveGames(t.db)).toEqual([
      {
        id: nsi.gameId,
        name: 'Next Station is...',
        trackers: [tracker(nsi.id, 'default'), tracker(other.id, 'ws-b')],
        categories: { twitch: '2129220622' },
        categoryCheckedAt: new Date('2026-10-16T10:00:00Z'),
      },
    ]);
  });

  it('never erases a known category with a null lookup', async () => {
    const game = await track();
    await saveCategories(t.db, game.gameId, { twitch: 'abc' }, null);
    await saveCategories(t.db, game.gameId, { twitch: null }, new Date());
    expect((await t.db.game.findUnique({ where: { id: game.gameId } }))?.twitchCategoryId).toBe('abc');
  });

  it("adds and removes a tracker's keywords, aliases and reject words by normalized form", async () => {
    const game = await track();
    expect(await editWordList(t.db, game.id, 'aliases', 'add', ' Sausage Game ')).toEqual({ list: ['Sausage Game'], changed: true });
    expect(await editWordList(t.db, game.id, 'aliases', 'add', 'sausage-game')).toEqual({ list: ['Sausage Game'], changed: false });
    await editWordList(t.db, game.id, 'rejectWords', 'add', 'dark souls');
    expect(await editWordList(t.db, game.id, 'aliases', 'rm', 'SAUSAGE GAME')).toEqual({ list: [], changed: true });
    expect(await editWordList(t.db, game.id, 'aliases', 'rm', 'nope')).toMatchObject({ changed: false });
    await expect(editWordList(t.db, game.id, 'aliases', 'add', '...')).rejects.toThrow(/no letters or digits/);
    expect(await editWordList(t.db, game.id, 'keywords', 'add', 'nextstationis')).toMatchObject({ changed: true });
    await editWordList(t.db, game.id, 'keywords', 'rm', 'next station is');
    await expect(editWordList(t.db, game.id, 'keywords', 'rm', 'nextstationis')).rejects.toThrow(/at least one keyword/);
    expect(await t.db.workspaceGame.findUnique({ where: { id: game.id } })).toMatchObject({
      keywords: ['nextstationis'],
      aliases: [],
      rejectWords: ['dark souls'],
    });
  });

  it('enforces each workspace plan’s alert-game limit (observe games are free) and validates settings', async () => {
    const nsi = await track(); // free plan: 1 alert game
    await expect(addGame(t.db, { steamAppId: 2, name: 'Second', keywords: ['second'], mode: 'alert' }, 'default')).rejects.toThrow(PlanLimitError);
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    await expect(addGame(t.db, { steamAppId: 2, name: 'Second', keywords: ['second'], mode: 'alert' }, 'ws-b')).resolves.toMatchObject({ mode: 'alert' });
    const research = await addGame(t.db, { steamAppId: 3, name: 'Research', keywords: ['research'], mode: 'observe' }, 'research');
    await updateGameSettings(t.db, research.id, { mode: 'alert' }); // research has no alert game yet
    await expect(addGame(t.db, { steamAppId: 4, name: 'More', keywords: ['more'], mode: 'observe' }, 'research')).resolves.toBeTruthy();
    await updateGameSettings(t.db, nsi.id, { mode: 'observe' });
    const back = await updateGameSettings(t.db, nsi.id, { mode: 'alert', moderationChannelId: '1290000000000000001', minViewers: 3 });
    expect(back).toMatchObject({ mode: 'alert', minViewers: 3, moderationChannelId: '1290000000000000001' });
    await expect(updateGameSettings(t.db, nsi.id, { minViewers: -1 })).rejects.toThrow(/minViewers/);
  });

  it('refuses to track a Steam app twice in a workspace and finds trackers by id, game id or Steam app id', async () => {
    const added = await addGame(t.db, { steamAppId: 3527290, name: 'PEAK', keywords: ['peak'], mode: 'observe' }, 'research');
    await expect(addGame(t.db, { steamAppId: 3527290, name: 'PEAK', keywords: [], mode: 'observe' }, 'research')).rejects.toThrow(
      GameExistsError,
    );
    expect((await findTracker(t.db, '3527290'))?.id).toBe(added.id);
    expect((await findTracker(t.db, added.id))?.game.name).toBe('PEAK');
    expect((await findTracker(t.db, added.gameId))?.id).toBe(added.id);
    expect(await findTracker(t.db, 'nope')).toBeNull();
    expect((await findGame(t.db, '3527290'))?.id).toBe(added.gameId);

    const second = await addGame(t.db, { steamAppId: 3527290, name: 'PEAK', keywords: ['peak'], mode: 'observe' }, 'default');
    await expect(findTracker(t.db, '3527290')).rejects.toThrow(AmbiguousGameError);
    expect((await findTracker(t.db, '3527290', 'default'))?.id).toBe(second.id);
    expect(await findTracker(t.db, added.id, 'default')).toBeNull(); // another workspace's tracker
  });
});
