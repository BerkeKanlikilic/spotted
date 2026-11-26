import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { logger } from '@spotted/core/lib/logger';
import { addGame } from '@spotted/core/storage/games';
import type { LiveStream, Platform, ScanGame, ScanResult, StreamProvider } from '@spotted/core/types';
import { Poller, type CategoryNotice } from '../src/core/poller.js';
import { createPollerStore } from '../src/storage/sightings.js';

const stream = (overrides: Partial<LiveStream> = {}): LiveStream => ({
  platform: 'twitch',
  streamId: 'tw-1',
  channelId: 'chan-1',
  channelName: 'Streamer',
  channelUrl: 'https://www.twitch.tv/streamer',
  title: 'Next Station is... first look',
  categoryName: 'Games + Demos',
  language: 'en',
  viewerCount: 3,
  startedAt: new Date('2026-10-16T09:00:00Z'),
  thumbnailUrl: null,
  ...overrides,
});

/** Fake provider: `categories` answers lookups by name, `own` holds streams per category id. */
class FakeProvider implements StreamProvider {
  categories: Record<string, string> = {};
  own: Record<string, LiveStream[]> = {};
  fallback: LiveStream[] = [];
  error: Error | null = null;
  initError: Error | null = null;
  initCalls = 0;
  scans: ScanGame[][] = [];
  constructor(readonly platform: Platform) {}
  async init() {
    this.initCalls++;
    if (this.initError) throw this.initError;
  }
  async scan(games: readonly ScanGame[]): Promise<ScanResult> {
    this.scans.push(games.map((g) => ({ ...g })));
    if (this.error) throw this.error;
    const resolved = new Map<string, string | null>();
    const own = new Map<string, LiveStream[]>();
    for (const g of games) {
      let categoryId = g.categoryId;
      if (!categoryId && g.resolveCategory) {
        categoryId = this.categories[g.name] ?? null;
        resolved.set(g.id, categoryId);
      }
      if (categoryId) own.set(g.id, this.own[categoryId] ?? []);
    }
    return { resolved, own, fallback: this.fallback, requests: 1 };
  }
}

const t = useTestDb();
let clock: Date;
let alertGameId: string;
let alertTrackerId: string;
const NSI = { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is', 'nextstationis'], mode: 'alert' } as const;
beforeEach(async () => {
  clock = new Date('2026-10-16T10:00:00Z');
  ({ gameId: alertGameId, id: alertTrackerId } = await addGame(t.db, { ...NSI, keywords: [...NSI.keywords] }, 'default'));
});

const makePoller = (providers: StreamProvider[]) =>
  new Poller({ providers, store: createPollerStore(t.db, () => clock), logger, now: () => clock });

const coverage = () => t.db.coverageItem.findMany({ include: { game: true }, orderBy: [{ externalId: 'asc' }] });

const sightings = () =>
  t.db.sighting.findMany({ include: { game: true }, orderBy: [{ streamId: 'asc' }, { game: { name: 'asc' } }] });

describe('Poller', () => {
  it('gives a new matching stream of an alert game exactly one coverage item across cycles', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    const poller = makePoller([twitch]);

    const first = await poller.runCycle();
    const second = await poller.runCycle();

    expect((await coverage()).map((c) => [c.game.name, c.externalId, c.matchSource, c.matchedKeyword, c.status])).toEqual([
      ['Next Station is...', 'tw-1', 'title', 'next station is', 'pending'],
    ]);
    expect(first).toMatchObject({ games: 1, candidates: 1, matched: 1, newSightings: 1, newCoverage: 1, requests: { twitch: 1 } });
    expect(second).toMatchObject({ matched: 1, newSightings: 0, newCoverage: 0 });
  });

  it('never duplicates coverage after a restart (dedup lives in the database)', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    await makePoller([twitch]).runCycle();
    expect(await makePoller([twitch]).runCycle()).toMatchObject({ newCoverage: 0 });
    expect(await t.db.coverageItem.count()).toBe(1);
  });

  it('auto-approves category streams of an alert game and snapshots them', async () => {
    await t.db.game.update({ where: { id: alertGameId }, data: { twitchCategoryId: '2129220622' } });
    const twitch = new FakeProvider('twitch');
    twitch.own = {
      '2129220622': [stream({ streamId: 'cat', title: 'chill evening', categoryName: 'Next Station is...', thumbnailUrl: 'https://t/1.jpg' })],
    };
    const poller = makePoller([twitch]);
    await poller.runCycle();
    twitch.own['2129220622'] = [stream({ streamId: 'cat', title: 'renamed later', viewerCount: 30 })];
    clock = new Date('2026-10-16T10:01:30Z');
    await poller.runCycle();

    expect(await t.db.coverageItem.findFirst()).toMatchObject({
      type: 'stream',
      matchSource: 'category',
      matchedKeyword: null,
      status: 'auto_approved',
      moderatedBy: 'auto',
      title: 'chill evening', // snapshot at discovery
      creatorName: 'Streamer',
      thumbnailUrl: 'https://t/1.jpg',
      viewers: 3,
      peakViewers: 30,
      url: 'https://www.twitch.tv/streamer',
    });
  });

  it('records streams of a blocked channel as blocked, never pending', async () => {
    await t.db.blockRule.create({ data: { workspaceId: 'default', platform: 'twitch', channelId: 'chan-1', createdBy: 'test' } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    await makePoller([twitch]).runCycle();
    expect(await t.db.coverageItem.findFirst()).toMatchObject({ status: 'blocked', moderatedBy: expect.stringMatching(/^rule:/) });
  });

  it('matches one fallback scan against every game; observe games are recorded silently', async () => {
    await addGame(t.db, { steamAppId: 1, name: 'Peak', keywords: ['peak'], mode: 'observe' }, 'research');
    await addGame(t.db, { steamAppId: 2, name: 'Dredge', keywords: ['dredge'], mode: 'observe' }, 'research');
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [
      stream({ streamId: 'both', title: 'PEAK then Next Station is...' }),
      stream({ streamId: 'peak', title: 'peak with friends', channelId: 'c2' }),
      stream({ streamId: 'noise', title: 'speaking of nothing', channelId: 'c3' }),
    ];
    await makePoller([twitch]).runCycle();

    expect(twitch.scans).toHaveLength(1); // one scan (= one fallback fetch) per cycle for all games
    expect((await sightings()).map((s) => [s.streamId, s.game.name, s.matchSource, s.titleMatches])).toEqual([
      ['both', 'Next Station is...', 'title', true],
      ['both', 'Peak', 'title', true],
      ['peak', 'Peak', 'title', true],
    ]);
    expect((await coverage()).map((c) => c.externalId)).toEqual(['both']); // only the alert game gets coverage
  });

  it('records alias-only matches as `alias` sightings and lets reject words veto', async () => {
    const misery = await addGame(t.db, { steamAppId: 1, name: 'MISERY', keywords: ['MISERY'], mode: 'observe', twitchCategoryId: '7' }, 'research');
    await t.db.workspaceGame.update({ where: { id: misery.id }, data: { aliases: ['misery zone'], rejectWords: ['dark souls'] } });
    const twitch = new FakeProvider('twitch');
    twitch.own = { '7': [stream({ streamId: 'own', title: 'misery but dark souls', categoryName: 'MISERY' })] };
    twitch.fallback = [
      stream({ streamId: 'alias', title: 'back in the #MiseryZone', channelId: 'c2' }),
      stream({ streamId: 'vetoed', title: 'The Burning Misery that is Dark Souls 3', channelId: 'c3' }),
    ];
    await makePoller([twitch]).runCycle();

    expect((await sightings()).map((s) => [s.streamId, s.matchSource, s.titleMatches])).toEqual([
      ['alias', 'alias', true],
      ['own', 'category', false], // still recorded (ground truth); the reject word vetoes the title match
    ]);
  });

  it('records every own-category stream as a category sighting and computes titleMatches', async () => {
    await addGame(t.db, { steamAppId: 1, name: 'Peak', keywords: ['peak'], mode: 'observe', twitchCategoryId: '555' }, 'research');
    const twitch = new FakeProvider('twitch');
    twitch.own = {
      '555': [
        stream({ streamId: 'chill', title: 'chill evening', categoryName: 'Peak' }),
        stream({ streamId: 'named', title: 'PEAK with the boys', categoryName: 'Peak', channelId: 'c2' }),
      ],
    };
    await makePoller([twitch]).runCycle();

    expect((await sightings()).map((s) => [s.streamId, s.matchSource, s.titleMatches])).toEqual([
      ['chill', 'category', false],
      ['named', 'category', true],
    ]);
  });

  it('updates peak viewers and last-seen for a known stream without re-alerting', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream({ viewerCount: 3 })];
    const poller = makePoller([twitch]);
    await poller.runCycle();

    clock = new Date('2026-10-16T10:01:30Z');
    twitch.fallback = [stream({ viewerCount: 40 })];
    await poller.runCycle();
    clock = new Date('2026-10-16T10:03:00Z');
    twitch.fallback = [stream({ viewerCount: 12 })];
    await poller.runCycle();

    const [row] = await sightings();
    expect(row).toMatchObject({ viewerCount: 3, peakViewers: 40, lastSeenAt: new Date('2026-10-16T10:01:30Z') });
    expect(await t.db.coverageItem.count()).toBe(1);

    clock = new Date('2026-10-16T10:07:00Z'); // nothing changed, but last-seen is 5+ minutes old
    await poller.runCycle();
    expect((await sightings())[0]?.lastSeenAt).toEqual(new Date('2026-10-16T10:07:00Z'));
  });

  it('upgrades a title sighting to category when the stream moves into the game category', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    const poller = makePoller([twitch]);
    await poller.runCycle();

    twitch.categories = { 'Next Station is...': '2129220622' };
    twitch.fallback = [];
    twitch.own = { '2129220622': [stream({ categoryName: 'Next Station is...' })] };
    clock = new Date('2026-10-16T16:00:00Z'); // past the 6h category refresh
    await poller.runCycle();

    expect((await sightings()).map((s) => [s.matchSource, s.titleMatches])).toEqual([['category', true]]);
  });

  it('resolves missing categories, saves them, and re-checks only missing ones after 6 hours', async () => {
    const twitch = new FakeProvider('twitch');
    const kick = new FakeProvider('kick');
    twitch.categories = { 'Next Station is...': 'tw-cat' };
    const poller = makePoller([twitch, kick]);

    await poller.runCycle();
    expect(twitch.scans[0]?.[0]).toMatchObject({ categoryId: null, resolveCategory: true });
    expect(await t.db.game.findUnique({ where: { id: alertGameId } })).toMatchObject({
      twitchCategoryId: 'tw-cat',
      kickCategoryId: null,
      categoryCheckedAt: clock,
    });

    clock = new Date('2026-10-16T11:00:00Z');
    await poller.runCycle();
    expect(twitch.scans[1]?.[0]).toMatchObject({ categoryId: 'tw-cat', resolveCategory: false });
    expect(kick.scans[1]?.[0]).toMatchObject({ categoryId: null, resolveCategory: false }); // not due yet

    clock = new Date('2026-10-16T16:00:00Z');
    kick.categories = { 'Next Station is...': 'kick-cat' };
    await poller.runCycle();
    expect(twitch.scans[2]?.[0]).toMatchObject({ resolveCategory: false }); // already known
    expect(kick.scans[2]?.[0]).toMatchObject({ resolveCategory: true });
    expect((await t.db.game.findUnique({ where: { id: alertGameId } }))?.kickCategoryId).toBe('kick-cat');
  });

  it('announces a category that appears on a re-check, never on a new game’s first lookup', async () => {
    await addGame(t.db, { steamAppId: 1, name: 'Peak', keywords: ['peak'], mode: 'observe' }, 'research');
    const twitch = new FakeProvider('twitch');
    const kick = new FakeProvider('kick');
    const notices: CategoryNotice[] = [];
    const poller = new Poller({
      providers: [twitch, kick],
      store: createPollerStore(t.db, () => clock),
      logger,
      now: () => clock,
      onCategoryAppeared: async (n) => void notices.push(n),
    });

    twitch.categories = { Peak: 'peak-cat' };
    await poller.runCycle(); // first lookup: Peak already had a category — nothing appeared
    expect(notices).toEqual([]);

    twitch.categories = { Peak: 'peak-cat', 'Next Station is...': 'nsi-cat' };
    clock = new Date('2026-10-16T16:00:00Z');
    await poller.runCycle();
    clock = new Date('2026-10-16T22:00:00Z');
    await poller.runCycle();
    expect(notices).toEqual([
      {
        game: { id: alertGameId, name: 'Next Station is...', mode: 'alert' },
        platform: 'twitch',
        categoryId: 'nsi-cat',
        categoryName: null,
        stillMissing: ['kick'],
      },
    ]);
  });

  it('keeps found categories but retries the check next cycle when a provider failed', async () => {
    const twitch = new FakeProvider('twitch');
    const kick = new FakeProvider('kick');
    twitch.categories = { 'Next Station is...': 'tw-cat' };
    kick.error = new Error('HTTP 503');
    const poller = makePoller([twitch, kick]);

    expect((await poller.runCycle()).failedProviders).toEqual(['kick']);
    expect(await t.db.game.findUnique({ where: { id: alertGameId } })).toMatchObject({
      twitchCategoryId: 'tw-cat',
      categoryCheckedAt: null,
    });

    kick.error = null;
    await poller.runCycle();
    expect(kick.scans[1]?.[0]).toMatchObject({ resolveCategory: true });
  });

  it('ignores disabled games', async () => {
    await t.db.workspaceGame.update({ where: { id: alertTrackerId }, data: { isActive: false } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    const summary = await makePoller([twitch]).runCycle();
    expect(summary).toMatchObject({ games: 0, matched: 0 });
    expect(twitch.scans).toEqual([]);
  });

  it('keeps reporting other providers when one fails', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.error = new Error('HTTP 503');
    const kick = new FakeProvider('kick');
    kick.fallback = [stream({ platform: 'kick', streamId: 'k-1', channelId: 'k-chan' })];
    const summary = await makePoller([twitch, kick]).runCycle();

    expect(summary.failedProviders).toEqual(['twitch']);
    expect((await coverage()).map((c) => c.externalId)).toEqual(['k-1']);
  });

  it('retries init on the next cycle after a failed init', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.initError = new Error('401 invalid client');
    twitch.fallback = [stream()];
    const poller = makePoller([twitch]);

    expect((await poller.runCycle()).failedProviders).toEqual(['twitch']);
    twitch.initError = null;
    await poller.runCycle();
    await poller.runCycle();

    expect(twitch.initCalls).toBe(2);
    expect(await t.db.sighting.count()).toBe(1);
  });
});

describe('Poller, tenant isolation (one game, two workspaces)', () => {
  let otherTrackerId: string;
  beforeEach(async () => {
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    ({ id: otherTrackerId } = await addGame(t.db, { ...NSI, keywords: ['next station is'] }, 'ws-b'));
  });

  const itemsByWorkspace = async () =>
    (await t.db.coverageItem.findMany({ orderBy: [{ workspaceId: 'asc' }, { externalId: 'asc' }] })).map((c) => [
      c.workspaceId,
      c.externalId,
      c.status,
    ]);

  it('polls the game once and gives each workspace its own item for one sighting', async () => {
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    const summary = await makePoller([twitch]).runCycle();

    expect(twitch.scans[0]).toHaveLength(1); // one global game, scanned once
    expect(summary).toMatchObject({ games: 1, matched: 1, newSightings: 1, newCoverage: 2 });
    expect(await t.db.sighting.count()).toBe(1);
    expect(await itemsByWorkspace()).toEqual([
      ['default', 'tw-1', 'pending'],
      ['ws-b', 'tw-1', 'pending'],
    ]);
    const b = await t.db.coverageItem.findFirstOrThrow({ where: { workspaceId: 'ws-b' } });
    expect(b.workspaceGameId).toBe(otherTrackerId);
  });

  it("one workspace's reject word never removes the other's item", async () => {
    await t.db.workspaceGame.update({ where: { id: alertTrackerId }, data: { rejectWords: ['speedrun'] } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream({ title: 'Next Station is... speedrun' })];
    await makePoller([twitch]).runCycle();
    expect(await itemsByWorkspace()).toEqual([['ws-b', 'tw-1', 'pending']]);
    expect(await t.db.sighting.count()).toBe(1); // B's rules still caught it: the research record stays
  });

  it("one workspace's alias never creates items in the other", async () => {
    await t.db.workspaceGame.update({ where: { id: alertTrackerId }, data: { aliases: ['train game'] } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream({ title: 'the comfiest train game' })];
    await makePoller([twitch]).runCycle();
    expect(await itemsByWorkspace()).toEqual([['default', 'tw-1', 'pending']]);
    expect(await t.db.coverageItem.findFirst()).toMatchObject({ matchSource: 'alias', matchedKeyword: 'train game' });
  });

  it("one workspace's block rule never blocks the other's item", async () => {
    await t.db.blockRule.create({ data: { workspaceId: 'default', platform: 'twitch', channelId: 'chan-1', createdBy: 'test' } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()];
    await makePoller([twitch]).runCycle();
    expect(await itemsByWorkspace()).toEqual([
      ['default', 'tw-1', 'blocked'],
      ['ws-b', 'tw-1', 'pending'],
    ]);
  });

  it("each workspace's own policy decides a category stream", async () => {
    await t.db.game.update({ where: { id: alertGameId }, data: { twitchCategoryId: 'nsi' } });
    await t.db.workspaceGame.update({ where: { id: otherTrackerId }, data: { autoApproveCategoryMatches: false } });
    const twitch = new FakeProvider('twitch');
    twitch.own = { nsi: [stream({ title: 'chill evening' })] };
    await makePoller([twitch]).runCycle();
    expect(await itemsByWorkspace()).toEqual([
      ['default', 'tw-1', 'auto_approved'],
      ['ws-b', 'tw-1', 'pending'],
    ]);
  });

  it('an observe tracker records the sighting without creating items', async () => {
    await t.db.workspaceGame.update({ where: { id: otherTrackerId }, data: { mode: 'observe' } });
    await t.db.workspaceGame.update({ where: { id: alertTrackerId }, data: { rejectWords: ['first look'] } });
    const twitch = new FakeProvider('twitch');
    twitch.fallback = [stream()]; // "Next Station is... first look"
    await makePoller([twitch]).runCycle();
    expect(await t.db.sighting.count()).toBe(1);
    expect(await t.db.coverageItem.count()).toBe(0);
  });
});
