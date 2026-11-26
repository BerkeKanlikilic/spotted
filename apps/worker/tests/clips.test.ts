import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { logger } from '@spotted/core/lib/logger';
import { addGame, updateGameSettings, type TrackerWithGame } from '@spotted/core/storage/games';
import { ClipWatcher } from '../src/clips/watcher.js';
import { shareChannelFor } from '../src/coverage/publisher.js';
import type { ClipWindow, TwitchClip } from '../src/providers/twitch.js';
import { createClipStore } from '../src/storage/clips.js';
import { createHeartbeatStore } from '../src/storage/heartbeat.js';

const t = useTestDb();
const NOW = new Date('2026-10-30T12:00:00Z');
const HOUR = 3_600_000;
const INTERVAL = 4 * HOUR;

const clip = (id: string, over: Partial<TwitchClip> = {}): TwitchClip => ({
  id,
  url: `https://clips.twitch.tv/${id}`,
  broadcasterId: 'b1',
  broadcasterName: 'Streamer',
  title: `Clip ${id}`,
  views: 12,
  language: 'en',
  createdAt: new Date(NOW.getTime() - HOUR),
  thumbnailUrl: 'https://clips-media-assets.twitch.tv/x.jpg',
  ...over,
});

function fakeApi(pages: { clips: TwitchClip[]; cursor?: string }[] = []) {
  const calls: { kind: string; id: string; window: ClipWindow; cursor?: string | undefined }[] = [];
  let next = 0;
  const page = () => pages[next++] ?? { clips: [] };
  return {
    calls,
    getClipsForGame: async (id: string, window: ClipWindow, cursor?: string) => (calls.push({ kind: 'game', id, window, cursor }), page()),
    getClipsForBroadcaster: async (id: string, window: ClipWindow) => (calls.push({ kind: 'broadcaster', id, window }), page()),
  };
}

const watcher = (api: ReturnType<typeof fakeApi>, now = NOW) => new ClipWatcher({ api, store: createClipStore(t.db), logger, intervalMs: INTERVAL, now: () => now });
const clipItems = () => t.db.coverageItem.findMany({ where: { type: 'clip' }, orderBy: { externalId: 'asc' } });

let alert: TrackerWithGame;

beforeEach(async () => {
  alert = await addGame(t.db, { steamAppId: 1, name: 'Busy Game', keywords: ['busy game'], mode: 'alert', twitchCategoryId: 'cat1' }, 'default');
});

async function streamItem(tracker: TrackerWithGame, status: 'auto_approved' | 'approved_silent' | 'pending' | 'rejected', startedAt = new Date(NOW.getTime() - 5 * HOUR)) {
  const creator = await t.db.creator.upsert({
    where: { platform_platformId: { platform: 'twitch', platformId: 'b1' } },
    create: { platform: 'twitch', platformId: 'b1', displayName: 'Streamer', url: 'https://www.twitch.tv/streamer' },
    update: {},
  });
  const sighting = await t.db.sighting.create({
    data: { platform: 'twitch', streamId: `s-${status}`, gameId: tracker.gameId, creatorId: creator.id, title: 't', viewerCount: 5, peakViewers: 5, startedAt, lastSeenAt: new Date(startedAt.getTime() + 2 * HOUR), matchSource: 'title', titleMatches: true },
  });
  return t.db.coverageItem.create({
    data: { workspaceId: tracker.workspaceId, gameId: tracker.gameId, workspaceGameId: tracker.id, platform: 'twitch', type: 'stream', externalId: `s-${status}`, sightingId: sighting.id, creatorId: creator.id, url: 'https://www.twitch.tv/streamer', title: 't', creatorName: 'Streamer', publishedAt: startedAt, matchSource: 'title', status },
  });
}

describe('clips of a game with a category', () => {
  it('stores a snapshot that follows auto-approve, and no duplicates across runs', async () => {
    const api = fakeApi([{ clips: [clip('c1', { views: 40 })] }]);
    const summary = await watcher(api).tick(20);
    expect(summary).toEqual({ requests: 1, clips: 1, newItems: 1 });
    expect(api.calls[0]).toMatchObject({ kind: 'game', id: 'cat1' });
    expect(api.calls[0]!.window.from).toEqual(new Date(NOW.getTime() - 24 * HOUR)); // first look
    const [item] = await clipItems();
    expect(item).toMatchObject({ type: 'clip', platform: 'twitch', externalId: 'c1', url: 'https://clips.twitch.tv/c1', title: 'Clip c1', creatorName: 'Streamer', viewers: 40, matchSource: 'category', status: 'auto_approved', moderatedBy: 'auto' });

    const later = new Date(NOW.getTime() + INTERVAL);
    const again = fakeApi([{ clips: [clip('c1', { views: 99 })] }]);
    expect((await watcher(again, later).tick(20)).newItems).toBe(0);
    expect(await clipItems()).toHaveLength(1);
    expect((await clipItems())[0]!.viewers).toBe(40); // the snapshot stays
    expect(again.calls[0]!.window.from).toEqual(new Date(NOW.getTime() - HOUR)); // since the last check, with overlap
  });

  it('goes to moderation when the game doesn’t auto-approve', async () => {
    await updateGameSettings(t.db, alert.id, { autoApproveCategoryMatches: false });
    await watcher(fakeApi([{ clips: [clip('c1')] }])).tick(20);
    expect((await clipItems())[0]).toMatchObject({ status: 'pending' });
  });

  it('waits for the interval', async () => {
    await watcher(fakeApi()).tick(20);
    const api = fakeApi();
    await watcher(api, new Date(NOW.getTime() + INTERVAL - 1)).tick(20);
    expect(api.calls).toEqual([]);
  });

  it('gives each workspace its own item, with its own block rule', async () => {
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    await addGame(t.db, { steamAppId: 1, name: 'Busy Game', keywords: ['busy game'], mode: 'alert' }, 'ws-b');
    await t.db.blockRule.create({ data: { workspaceId: 'ws-b', platform: 'twitch', channelId: 'b1', createdBy: 'test' } });
    const summary = await watcher(fakeApi([{ clips: [clip('c1')] }])).tick(20);
    expect(summary.newItems).toBe(2);
    const items = await clipItems();
    expect(items.find((i) => i.workspaceId === 'default')?.status).toBe('auto_approved');
    expect(items.find((i) => i.workspaceId === 'ws-b')?.status).toBe('blocked');
  });

  it('reads up to 3 pages of an alert game and 1 of an observe game', async () => {
    const api = fakeApi([{ clips: [clip('c1')], cursor: 'p2' }, { clips: [clip('c2')], cursor: 'p3' }, { clips: [clip('c3')], cursor: 'p4' }]);
    await watcher(api).tick(20);
    expect(api.calls.map((c) => c.cursor)).toEqual([undefined, 'p2', 'p3']);

    await addGame(t.db, { steamAppId: 2, name: 'Research', keywords: ['research'], mode: 'observe', twitchCategoryId: 'cat2' }, 'research');
    const observe = fakeApi([{ clips: [clip('c9')], cursor: 'more' }]);
    await watcher(observe).tick(20);
    expect(observe.calls.map((c) => c.id)).toEqual(['cat2']);
    expect((await clipItems()).find((i) => i.externalId === 'c9')?.workspaceId).toBe('research');
  });

  it('keeps only an observe game’s top clips', async () => {
    await updateGameSettings(t.db, alert.id, { mode: 'observe' });
    const many = Array.from({ length: 30 }, (_, i) => clip(`c${String(i).padStart(2, '0')}`));
    await watcher(fakeApi([{ clips: many }])).tick(20);
    expect((await clipItems()).map((i) => i.externalId)).toEqual(many.slice(0, 10).map((c) => c.id));
  });

  it('stays within the budget, alert games first, and leaves the rest for the next tick', async () => {
    await addGame(t.db, { steamAppId: 2, name: 'Research', keywords: ['research'], mode: 'observe', twitchCategoryId: 'cat2' }, 'research');
    expect((await watcher(fakeApi()).tick(0)).requests).toBe(0);
    const tight = fakeApi();
    await watcher(tight).tick(1); // an alert game needs room for its 3 pages
    expect(tight.calls).toEqual([]);
    const enough = fakeApi([{ clips: [], cursor: 'p2' }, { clips: [], cursor: 'p3' }, { clips: [] }]);
    await watcher(enough).tick(3);
    expect(enough.calls.map((c) => c.id)).toEqual(['cat1', 'cat1', 'cat1']);
    const next = fakeApi();
    await watcher(next).tick(3);
    expect(next.calls.map((c) => c.id)).toEqual(['cat2']);
  });

  it('pauses after an API error and retries the game later', async () => {
    let calls = 0;
    const failing = { ...fakeApi(), getClipsForGame: async () => { calls++; throw new Error('Helix 500'); } };
    const w = new ClipWatcher({ api: failing, store: createClipStore(t.db), logger, intervalMs: INTERVAL, now: () => NOW });
    await w.tick(20);
    await w.tick(20);
    expect(calls).toBe(1);
    expect((await t.db.game.findFirstOrThrow()).clipsCheckedAt).toBeNull();
  });
});

describe('clips of a game without a category', () => {
  let noCategory: TrackerWithGame;
  beforeEach(async () => {
    await updateGameSettings(t.db, alert.id, { mode: 'observe' });
    noCategory = await addGame(t.db, { steamAppId: 3, name: 'New Demo', keywords: ['new demo'], mode: 'alert' }, 'default');
  });

  it('looks at an approved stream’s broadcaster in its time window; the clip needs moderation', async () => {
    const stream = await streamItem(noCategory, 'auto_approved');
    await t.db.game.update({ where: { id: alert.gameId }, data: { clipsCheckedAt: NOW } });
    const api = fakeApi([{ clips: [clip('w1')] }]);
    await watcher(api).tick(20);
    expect(api.calls).toEqual([{ kind: 'broadcaster', id: 'b1', window: { from: stream.publishedAt, to: new Date(stream.publishedAt.getTime() + 2 * HOUR + 10 * 60_000) } }]);
    expect((await clipItems())[0]).toMatchObject({ gameId: noCategory.gameId, matchSource: 'creator_stream', status: 'pending' });
    expect((await t.db.coverageItem.findUniqueOrThrow({ where: { id: stream.id } })).clipsCheckedAt).toEqual(NOW);
  });

  it('skips unapproved and old streams, and re-checks only after the interval', async () => {
    await t.db.game.update({ where: { id: alert.gameId }, data: { clipsCheckedAt: NOW } });
    await streamItem(noCategory, 'pending');
    await streamItem(noCategory, 'rejected');
    await streamItem(noCategory, 'approved_silent', new Date(NOW.getTime() - 96 * HOUR));
    const none = fakeApi();
    await watcher(none).tick(20);
    expect(none.calls).toEqual([]);

    await streamItem(noCategory, 'auto_approved');
    await watcher(fakeApi()).tick(20);
    const soon = fakeApi();
    await watcher(soon, new Date(NOW.getTime() + HOUR)).tick(20);
    expect(soon.calls).toEqual([]);
  });
});

describe('clips elsewhere', () => {
  it('share to the clip channel, else the fallback channel', async () => {
    await updateGameSettings(t.db, alert.id, { clipChannelId: 'clips', fallbackChannelId: 'all', streamChannelId: 'streams' });
    const tracker = await t.db.workspaceGame.findUniqueOrThrow({ where: { id: alert.id } });
    const target = (type: 'clip' | 'stream', wg = tracker) => shareChannelFor({ type, workspaceGame: wg } as never);
    expect(target('clip')).toBe('clips');
    expect(target('clip', { ...tracker, clipChannelId: null })).toBe('all');
    expect(target('stream')).toBe('streams');
  });

  it('are counted in the heartbeat', async () => {
    await watcher(fakeApi([{ clips: [clip('c1')] }])).tick(20);
    const stats = await createHeartbeatStore(t.db, { now: () => NOW }).stats(new Date(NOW.getTime() - 24 * HOUR));
    expect(stats.clipsFound).toBe(1);
  });
});
