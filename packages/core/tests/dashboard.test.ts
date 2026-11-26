import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { syncModeratedMessages } from '../src/discord/sync.js';
import { csvSafe } from '../src/storage/dashboard.js';
import { getItem } from '../src/storage/coverage.js';
import { addGame, type TrackerWithGame } from '../src/storage/games.js';
import { workspaceScope, type WorkspaceScope } from '../src/storage/tenant.js';

const t = useTestDb();
const actor = { kind: 'discord', id: '1', name: 'alice' } as const;
let alice: WorkspaceScope;
let bob: WorkspaceScope;
let aliceTracker: TrackerWithGame;
let bobTracker: TrackerWithGame;
let streamer: string;
let youtuber: string;
let n = 0;

interface ItemOverrides {
  platform?: string;
  type?: 'stream' | 'video' | 'clip';
  status?: 'pending' | 'approved_shared' | 'approved_silent' | 'rejected' | 'blocked' | 'auto_approved';
  creatorId?: string;
  title?: string;
  viewers?: number | null;
  peakViewers?: number | null;
  publishedAt?: Date;
  isTest?: boolean;
  moderationChannelId?: string;
  moderationMessageId?: string;
}

const item = (tracker: TrackerWithGame, o: ItemOverrides = {}) =>
  t.db.coverageItem.create({
    data: {
      workspaceId: tracker.workspaceId,
      gameId: tracker.gameId,
      workspaceGameId: tracker.id,
      platform: 'twitch',
      type: 'stream',
      externalId: `x${++n}`,
      creatorId: streamer,
      url: 'https://twitch.tv/s',
      title: 'Next Station is... first look',
      creatorName: 'Streamer',
      publishedAt: new Date('2026-10-20T12:00:00Z'),
      matchSource: 'title',
      status: 'pending',
      ...o,
    },
  });

/** Alice owns "default", Bob owns "ws-b"; both track the same game. */
beforeEach(async () => {
  await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
  const user = (id: string, discordId: string) =>
    t.db.user.create({ data: { id, name: id, email: `${discordId}@discord.placeholder.invalid`, discordId, username: id, discordCreatedAt: new Date('2020-01-01T00:00:00Z') } });
  await user('alice', '1');
  await user('bob', '2');
  await t.db.membership.create({ data: { userId: 'alice', workspaceId: 'default' } });
  await t.db.membership.create({ data: { userId: 'bob', workspaceId: 'ws-b' } });
  const game = () => ({ steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }) as const;
  aliceTracker = await addGame(t.db, { ...game(), keywords: ['next station is'] }, 'default');
  bobTracker = await addGame(t.db, { ...game(), keywords: ['next station is'] }, 'ws-b');
  streamer = (await t.db.creator.create({ data: { platform: 'twitch', platformId: 'c1', displayName: 'Streamer', url: 'https://twitch.tv/s' } })).id;
  youtuber = (await t.db.creator.create({ data: { platform: 'youtube', platformId: 'y1', displayName: 'Tuber', url: 'https://youtube.com/c/y' } })).id;
  alice = await workspaceScope(t.db, 'alice', 'default');
  bob = await workspaceScope(t.db, 'bob', 'ws-b');
});

describe('coverage feed', () => {
  it("lists only the workspace's own items, newest first, without test items", async () => {
    const old = await item(aliceTracker, { publishedAt: new Date('2026-10-01T00:00:00Z') });
    const fresh = await item(aliceTracker, { publishedAt: new Date('2026-10-02T00:00:00Z') });
    await item(aliceTracker, { isTest: true });
    await item(bobTracker);
    expect((await alice.listCoverage()).items.map((i) => i.id)).toEqual([fresh.id, old.id]);
  });

  it('filters by platform, type, status and date range', async () => {
    const video = await item(aliceTracker, { platform: 'youtube', type: 'video', status: 'approved_silent', creatorId: youtuber, publishedAt: new Date('2026-10-05T00:00:00Z') });
    const stream = await item(aliceTracker, { publishedAt: new Date('2026-10-10T00:00:00Z') });
    const ids = async (f: Parameters<WorkspaceScope['listCoverage']>[0]) => (await alice.listCoverage(f)).items.map((i) => i.id);
    expect(await ids({ platform: 'youtube' })).toEqual([video.id]);
    expect(await ids({ type: 'stream' })).toEqual([stream.id]);
    expect(await ids({ status: 'approved_silent' })).toEqual([video.id]);
    expect(await ids({ to: new Date('2026-10-06T00:00:00Z') })).toEqual([video.id]);
    expect(await ids({ from: new Date('2026-10-06T00:00:00Z') })).toEqual([stream.id]);
  });

  it('pages through with a cursor', async () => {
    for (let i = 1; i <= 3; i++) await item(aliceTracker, { publishedAt: new Date(`2026-10-0${i}T00:00:00Z`) });
    const first = await alice.listCoverage({}, { take: 2 });
    expect(first.items).toHaveLength(2);
    const second = await alice.listCoverage({}, { take: 2, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });

  it("a filter naming another workspace's tracker or cursor returns nothing of theirs", async () => {
    const theirs = await item(bobTracker);
    await item(aliceTracker);
    expect((await alice.listCoverage({ trackerId: bobTracker.id })).items).toEqual([]);
    expect((await alice.listCoverage({}, { cursor: theirs.id })).items.map((i) => i.id)).not.toContain(theirs.id);
  });

  it('counts pending items of the workspace only', async () => {
    await item(aliceTracker);
    await item(aliceTracker, { status: 'rejected' });
    await item(aliceTracker, { isTest: true });
    await item(bobTracker);
    expect(await alice.countPending()).toBe(1);
  });
});

describe('stats', () => {
  it('counts approved items only, per UTC day and platform', async () => {
    const day = new Date('2026-10-20T23:30:00Z');
    await item(aliceTracker, { status: 'auto_approved', publishedAt: day });
    await item(aliceTracker, { status: 'approved_shared', publishedAt: day });
    await item(aliceTracker, { status: 'approved_silent', platform: 'youtube', type: 'video', creatorId: youtuber, publishedAt: new Date('2026-10-21T00:30:00Z') });
    await item(aliceTracker, { status: 'rejected', publishedAt: day });
    await item(aliceTracker, { status: 'pending', publishedAt: day });
    await item(aliceTracker, { status: 'auto_approved', isTest: true, publishedAt: day });
    await item(bobTracker, { status: 'auto_approved', publishedAt: day });
    const stats = await alice.stats();
    expect(stats.items).toBe(3);
    expect(stats.daily).toEqual([
      { day: '2026-10-20', platform: 'twitch', items: 2 },
      { day: '2026-10-21', platform: 'youtube', items: 1 },
    ]);
  });

  it('adds up stream peaks and leaves YouTube views out (API policy)', async () => {
    await item(aliceTracker, { status: 'auto_approved', viewers: 10, peakViewers: 40 });
    await item(aliceTracker, { status: 'auto_approved', viewers: 25, peakViewers: 25 });
    await item(aliceTracker, { status: 'approved_silent', platform: 'youtube', type: 'video', creatorId: youtuber, viewers: 90000 });
    const stats = await alice.stats();
    expect(stats.peakViewers).toBe(40);
    expect(stats.totalViewers).toBe(65);
    expect(stats.topCreators.find((c) => c.name === 'Tuber')?.peakViewers).toBeNull();
  });

  it('keeps clip views out of the viewer totals', async () => {
    await item(aliceTracker, { status: 'auto_approved', viewers: 10, peakViewers: 40 });
    await item(aliceTracker, { status: 'auto_approved', type: 'clip', viewers: 5000 });
    const stats = await alice.stats();
    expect(stats).toMatchObject({ items: 2, peakViewers: 40, totalViewers: 40 });
  });

  it('ranks creators by approved items, then peak viewers', async () => {
    const big = (await t.db.creator.create({ data: { platform: 'twitch', platformId: 'c2', displayName: 'Big', url: 'https://twitch.tv/b' } })).id;
    await item(aliceTracker, { status: 'auto_approved', peakViewers: 5 });
    await item(aliceTracker, { status: 'auto_approved', peakViewers: 6 });
    await item(aliceTracker, { status: 'auto_approved', creatorId: big, peakViewers: 500 });
    await item(aliceTracker, { status: 'auto_approved', creatorId: youtuber, platform: 'youtube', type: 'video', viewers: 900 });
    expect((await alice.stats()).topCreators.map((c) => c.name)).toEqual(['Streamer', 'Big', 'Tuber']);
  });

  it('applies the date range', async () => {
    await item(aliceTracker, { status: 'auto_approved', publishedAt: new Date('2026-10-01T00:00:00Z') });
    await item(aliceTracker, { status: 'auto_approved', publishedAt: new Date('2026-10-20T00:00:00Z') });
    expect((await alice.stats({ from: new Date('2026-10-10T00:00:00Z') })).items).toBe(1);
    expect((await alice.stats({ trackerId: bobTracker.id })).items).toBe(0);
  });
});

describe('CSV export', () => {
  it("exports the workspace's approved items only", async () => {
    await item(aliceTracker, { status: 'approved_shared', title: 'Good, one', viewers: 7, peakViewers: 12 });
    await item(aliceTracker, { status: 'rejected', title: 'Bad' });
    await item(aliceTracker, { status: 'auto_approved', title: 'Sample', isTest: true });
    await item(bobTracker, { status: 'approved_shared', title: 'Theirs' });
    const lines = (await alice.exportCsv()).trim().split('\n');
    expect(lines[0]).toBe('date,platform,type,creator,url,title,viewers_or_views,language');
    expect(lines).toEqual([lines[0], '2026-10-20T12:00:00.000Z,twitch,stream,Streamer,https://twitch.tv/s,"Good, one",12,']);
  });

  it('defuses spreadsheet formulas in other people\'s text', async () => {
    expect(csvSafe('=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(csvSafe('@cmd')).toBe("'@cmd");
    expect(csvSafe('Plain title')).toBe('Plain title');
    await item(aliceTracker, { status: 'auto_approved', title: '=1+1' });
    expect(await alice.exportCsv()).toContain("'=1+1");
  });
});

describe('block list', () => {
  it("lists and removes the workspace's own rules only", async () => {
    const own = await item(aliceTracker);
    await alice.moderate(own.id, 'block', actor);
    const theirs = await item(bobTracker);
    await bob.moderate(theirs.id, 'block', actor);
    const [rule] = await alice.listBlockRules();
    const [bobRule] = await bob.listBlockRules();
    expect(rule).toMatchObject({ workspaceId: 'default', channelName: 'Streamer' });

    expect(await alice.removeBlockRule(bobRule!.id)).toBeNull();
    expect(await bob.listBlockRules()).toHaveLength(1);
    expect((await alice.removeBlockRule(rule!.id))?.id).toBe(rule!.id);
    expect(await alice.listBlockRules()).toEqual([]);
    expect((await getItem(t.db, own.id))?.status).toBe('blocked'); // past items keep their label
  });
});

describe('syncModeratedMessages', () => {
  const editor = (fail = false) => {
    const edits: { channel: string; message: string; content: string; buttons: number }[] = [];
    return {
      edits,
      edit: async (channel: string, message: string, m: { content: string; components: unknown[] }) => {
        if (fail) throw new Error('Unknown Message');
        edits.push({ channel, message, content: m.content, buttons: m.components.length });
      },
    };
  };

  it('edits the queue message of a dashboard moderation, like a click would', async () => {
    const own = await item(aliceTracker, { moderationChannelId: 'c1', moderationMessageId: 'm1' });
    const result = await alice.moderate(own.id, 'reject', actor);
    const bot = editor();
    expect(await syncModeratedMessages(bot, [result!.item])).toBe(0);
    expect(bot.edits).toEqual([{ channel: 'c1', message: 'm1', content: '👎 Rejected by <@1>', buttons: 0 }]);
  });

  it('also updates the other items a block took with it, and skips unposted ones', async () => {
    const first = await item(aliceTracker, { moderationChannelId: 'c1', moderationMessageId: 'm1' });
    await item(aliceTracker, { moderationChannelId: 'c1', moderationMessageId: 'm2' });
    await item(aliceTracker); // never posted
    const result = await alice.moderate(first.id, 'block', actor);
    const bot = editor();
    await syncModeratedMessages(bot, [result!.item, ...result!.alsoBlocked]);
    expect(bot.edits.map((e) => e.message).sort()).toEqual(['m1', 'm2']);
  });

  it('reports a failed edit without throwing (the moderation stands)', async () => {
    const own = await item(aliceTracker, { moderationChannelId: 'c1', moderationMessageId: 'm1' });
    const result = await alice.moderate(own.id, 'silent', actor);
    expect(await syncModeratedMessages(editor(true), [result!.item])).toBe(1);
    expect((await getItem(t.db, own.id))?.status).toBe('approved_silent');
  });
});
