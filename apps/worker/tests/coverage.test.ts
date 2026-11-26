import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { initialStatus, moderationCustomId, parseModerationCustomId, wantsShare } from '@spotted/core/coverage';
import { logger } from '@spotted/core/lib/logger';
import { getItem, moderate } from '@spotted/core/storage/coverage';
import { addGame, listActiveGames } from '@spotted/core/storage/games';
import type { LiveStream } from '@spotted/core/types';
import type { SightingMatch } from '../src/core/poller.js';
import { handleModerationClick } from '../src/coverage/moderation.js';
import { CoveragePublisher, type CoverageChannel } from '../src/coverage/publisher.js';
import { cacheBusted, moderationMessage, shareMessage, type OutgoingMessage } from '@spotted/core/discord/messages';
import { createCoverageStore } from '../src/storage/coverage-store.js';
import { createPollerStore } from '../src/storage/sightings.js';

const t = useTestDb();
let clock: Date;
let trackerId: string;
const NSI = { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' } as const;

beforeEach(async () => {
  clock = new Date('2026-10-17T10:00:00Z');
  ({ id: trackerId } = await addGame(t.db, { ...NSI, keywords: [...NSI.keywords] }, 'default'));
  await t.db.workspaceGame.update({
    where: { id: trackerId },
    data: { moderationChannelId: 'mod', streamChannelId: 'streams', fallbackChannelId: 'coverage', minViewers: 5 },
  });
});

let n = 0;
const stream = (overrides: Partial<LiveStream> = {}): LiveStream => {
  n++;
  return {
    platform: 'twitch',
    streamId: `s${n}`,
    channelId: `c${n}`,
    channelName: `Creator ${n}`,
    channelUrl: `https://www.twitch.tv/c${n}`,
    title: 'Next Station is... first look',
    categoryName: 'Games + Demos',
    language: 'en',
    viewerCount: 3,
    startedAt: clock,
    thumbnailUrl: `https://static-cdn.jtvnw.net/previews-ttv/live_user_c${n}-640x360.jpg`,
    ...overrides,
  };
};
const TITLE: SightingMatch = { source: 'title', titleMatches: true, keyword: 'next station is', needsModeration: false };
const CATEGORY: SightingMatch = { source: 'category', titleMatches: false, keyword: null, needsModeration: false };

/**
 * Records a stream through the poller's store for every alert tracker of the game (or the given
 * workspace's); returns the coverage item id (of that workspace, else the first).
 */
async function record(s: LiveStream, match: SightingMatch = TITLE, workspaceId = 'default'): Promise<string> {
  const [game] = await listActiveGames(t.db);
  const targets = game!.trackers.filter((tracker) => tracker.mode === 'alert').map((tracker) => ({ tracker, match }));
  const { id } = await createPollerStore(t.db, () => clock).record(game!, s, match, targets);
  return (await t.db.coverageItem.findFirstOrThrow({ where: { sightingId: id, workspaceId } })).id;
}

/** Fake Discord: records sends and edits; `failing` makes sends throw. */
function fakeChannel() {
  const sent: { channelId: string; message: OutgoingMessage }[] = [];
  const edits: { channelId: string; messageId: string; message: OutgoingMessage }[] = [];
  const state = { failing: false };
  const channel: CoverageChannel = {
    send: async (channelId, message) => {
      if (state.failing) throw new Error('Discord returned 50001 Missing Access');
      sent.push({ channelId, message });
      return { messageId: `m${sent.length}` };
    },
    edit: async (channelId, messageId, message) => void edits.push({ channelId, messageId, message }),
  };
  return { channel, sent, edits, state };
}

const actor = { kind: 'discord', id: '42', name: 'mod' } as const;
const publisherWith = (channel: CoverageChannel) =>
  new CoveragePublisher({ store: createCoverageStore(t.db), channel, logger, now: () => clock });

describe('coverage rules', () => {
  const policy = { autoApproveCategoryMatches: true, minViewers: 5 };

  it('trusts category matches and moderates everything else; blocked stays blocked', () => {
    expect(initialStatus('category', false, policy)).toBe('auto_approved');
    for (const source of ['title', 'alias', 'description', 'steam_link'] as const) expect(initialStatus(source, false, policy)).toBe('pending');
    expect(initialStatus('category', false, { ...policy, autoApproveCategoryMatches: false })).toBe('pending');
    expect(initialStatus('category', true, policy)).toBe('blocked');
  });

  it('shares auto-approved items from the minimum viewers on, moderator-approved ones always', () => {
    expect(wantsShare({ status: 'auto_approved', viewers: 1, peakViewers: 4 }, policy)).toBe(false);
    expect(wantsShare({ status: 'auto_approved', viewers: 1, peakViewers: 5 }, policy)).toBe(true);
    expect(wantsShare({ status: 'approved_shared', viewers: 0, peakViewers: 0 }, policy)).toBe(true);
    expect(wantsShare({ status: 'approved_silent', viewers: 99, peakViewers: 99 }, policy)).toBe(false);
  });

  it('round-trips button ids and rejects foreign ones', () => {
    expect(parseModerationCustomId(moderationCustomId('block', 'cm123'))).toEqual({ action: 'block', itemId: 'cm123' });
    expect(parseModerationCustomId('spotted:nuke:cm123')).toBeNull();
    expect(parseModerationCustomId('other:share:cm123')).toBeNull();
    expect(parseModerationCustomId('spotted:share:cm1:extra')).toBeNull();
  });
});

describe('moderate()', () => {
  it.each([
    ['share', 'approved_shared'],
    ['silent', 'approved_silent'],
    ['reject', 'rejected'],
    ['block', 'blocked'],
  ] as const)('%s persists %s with who and when, exactly once', async (action, status) => {
    const id = await record(stream());
    const first = await moderate(t.db, id, action, actor, clock);
    expect(first).toMatchObject({ changed: true, item: { status, moderatedBy: 'discord:42:mod', moderatedAt: clock } });
    const second = await moderate(t.db, id, 'reject', { ...actor, id: '7' }, clock);
    expect(second).toMatchObject({ changed: false, item: { status, moderatedBy: 'discord:42:mod' } });
  });

  it('block adds a rule, blocks that channel’s other pending items, and keeps it out of the queue for good', async () => {
    const channel = stream();
    const first = await record(channel);
    const second = await record({ ...channel, streamId: 'later-same-day' });
    const other = await record(stream());
    const result = await moderate(t.db, first, 'block', actor, clock);

    expect(result?.rule).toMatchObject({ workspaceId: 'default', platform: 'twitch', channelId: channel.channelId, createdBy: 'discord:42:mod' });
    expect(result?.alsoBlocked.map((i) => i.id)).toEqual([second]);
    expect((await getItem(t.db, second))?.status).toBe('blocked');
    expect((await getItem(t.db, other))?.status).toBe('pending');

    const tomorrow = await record({ ...channel, streamId: 'tomorrow' });
    expect(await getItem(t.db, tomorrow)).toMatchObject({ status: 'blocked', moderatedBy: `rule:${result!.rule!.id}` });
    const { channel: discord, sent } = fakeChannel();
    await publisherWith(discord).run();
    expect(sent.map((s) => s.channelId)).toEqual(['mod']); // only `other` reaches the queue
  });
});

describe('CoveragePublisher', () => {
  it('posts a title match to the moderation channel with four buttons, once', async () => {
    const id = await record(stream());
    const { channel, sent } = fakeChannel();
    const publisher = publisherWith(channel);
    expect(await publisher.run()).toEqual({ queued: 1, shared: 0, failures: 0 });
    expect(await publisher.run()).toEqual({ queued: 0, shared: 0, failures: 0 });

    expect(sent).toHaveLength(1);
    const { channelId, message } = sent[0]!;
    expect(channelId).toBe('mod');
    expect(message.content).toContain('Possible stream of **Next Station is...**');
    expect(message.components[0]?.components.map((b) => [b.label, b.custom_id])).toEqual([
      ['Approve & Share', `spotted:share:${id}`],
      ['Approve Silently', `spotted:silent:${id}`],
      ['Reject', `spotted:reject:${id}`],
      ['Block', `spotted:block:${id}`],
    ]);
    expect(await getItem(t.db, id)).toMatchObject({ moderationChannelId: 'mod', moderationMessageId: 'm1', claimedAt: null });
  });

  it('auto-posts a category match to the stream channel once it reaches the minimum viewers', async () => {
    const s = stream({ viewerCount: 2 });
    const id = await record(s, CATEGORY);
    const { channel, sent } = fakeChannel();
    const publisher = publisherWith(channel);
    expect(await publisher.run()).toMatchObject({ shared: 0 }); // 2 < minViewers 5

    await record({ ...s, viewerCount: 9 }, CATEGORY);
    expect(await publisher.run()).toMatchObject({ shared: 1 });
    expect(await publisher.run()).toMatchObject({ shared: 0 });
    expect(sent.map((x) => x.channelId)).toEqual(['streams']);
    expect(await getItem(t.db, id)).toMatchObject({ status: 'auto_approved', shareChannelId: 'streams', sharedAt: clock });
  });

  it('retries a failed post next run, and never posts items older than a day', async () => {
    await record(stream());
    const { channel, sent, state } = fakeChannel();
    const publisher = publisherWith(channel);
    state.failing = true;
    expect(await publisher.run()).toMatchObject({ queued: 0, failures: 1 });
    state.failing = false;
    expect(await publisher.run()).toMatchObject({ queued: 1 });

    await record(stream()); // discovered now…
    clock = new Date('2026-10-18T10:00:01Z'); // …and still unposted a day later
    expect(await publisher.run()).toMatchObject({ queued: 0 });
    expect(sent).toHaveLength(1);
  });

  it('skips an item another worker is posting (claim), and takes it over once the claim expires', async () => {
    const id = await record(stream());
    await t.db.coverageItem.update({ where: { id }, data: { claimedAt: clock } });
    const { channel, sent } = fakeChannel();
    expect(await publisherWith(channel).run()).toMatchObject({ queued: 0 });
    clock = new Date(clock.getTime() + 3 * 60 * 1000);
    expect(await publisherWith(channel).run()).toMatchObject({ queued: 1 });
    expect(sent).toHaveLength(1);
  });

  it('shares to the fallback channel when the type has none', async () => {
    await t.db.workspaceGame.update({ where: { id: trackerId }, data: { streamChannelId: null } });
    await record(stream({ viewerCount: 10 }), CATEGORY);
    const { channel, sent } = fakeChannel();
    await publisherWith(channel).run();
    expect(sent.map((s) => s.channelId)).toEqual(['coverage']);
  });
});

describe('moderation buttons', () => {
  async function queued() {
    const id = await record(stream());
    const discord = fakeChannel();
    const publisher = publisherWith(discord.channel);
    await publisher.run();
    const deps = { store: createCoverageStore(t.db), publisher, channel: discord.channel, logger, now: () => clock };
    return { id, discord, deps };
  }
  const click = (action: string, id: string, channelId = 'mod') => ({
    customId: `spotted:${action}:${id}`,
    channelId,
    user: { id: '42', name: 'mod' },
  });

  it('Approve & Share: updates the queue message, shares, then links the share', async () => {
    const { id, discord, deps } = await queued();
    const { reply, after } = await handleModerationClick(click('share', id), deps);
    expect(reply).toMatchObject({ type: 'update', message: { content: '👍 Approved & Shared by <@42>', components: [] } });
    await after?.();

    expect(discord.sent.map((s) => s.channelId)).toEqual(['mod', 'streams']);
    expect(discord.edits).toEqual([
      expect.objectContaining({ channelId: 'mod', messageId: 'm1', message: expect.objectContaining({ content: '👍 Approved & Shared by <@42> → <#streams>' }) }),
    ]);
    expect(await getItem(t.db, id)).toMatchObject({ status: 'approved_shared', sharedAt: clock, shareMessageId: 'm2' });
  });

  it.each([
    ['silent', '🤫 Approved silently by <@42>', 'approved_silent'],
    ['reject', '👎 Rejected by <@42>', 'rejected'],
    ['block', '⛔ Blocked by <@42> — Creator', 'blocked'],
  ])('%s: shows the result and shares nothing', async (action, content, status) => {
    const { id, discord, deps } = await queued();
    const { reply, after } = await handleModerationClick(click(action, id), deps);
    expect(reply.type === 'update' && reply.message.content).toContain(content);
    await after?.();
    expect(discord.sent).toHaveLength(1); // only the queue message
    expect((await getItem(t.db, id))?.status).toBe(status);
  });

  it('a second click shows the stored result and does nothing else', async () => {
    const { id, discord, deps } = await queued();
    await (await handleModerationClick(click('share', id), deps)).after?.();
    const again = await handleModerationClick({ ...click('reject', id), user: { id: '7', name: 'other' } }, deps);
    expect(again.after).toBeUndefined();
    expect(again.reply).toMatchObject({ type: 'update', message: { content: '👍 Approved & Shared by <@42> → <#streams>' } });
    expect(discord.sent).toHaveLength(2);
  });

  it('refuses clicks outside the item’s moderation channel and foreign buttons', async () => {
    const { id, deps } = await queued();
    expect((await handleModerationClick(click('share', id, 'general'), deps)).reply).toMatchObject({ type: 'ephemeral' });
    expect((await handleModerationClick({ ...click('share', id), customId: 'poll:yes' }, deps)).reply).toMatchObject({ type: 'ephemeral' });
    expect((await handleModerationClick(click('share', 'missing'), deps)).reply).toMatchObject({ type: 'ephemeral' });
    expect((await getItem(t.db, id))?.status).toBe('pending');
  });
});

describe('coverage messages', () => {
  it('builds embeds from stored data with a cache-busted image, and never puts a bare URL in the share text', async () => {
    const id = await record(stream({ title: 'Next Station is... @everyone', viewerCount: 12 }));
    const item = (await getItem(t.db, id))!;
    const queue = moderationMessage(item, 'Next Station is...');
    expect(queue.embeds[0]).toMatchObject({
      title: 'Next Station is... @everyone',
      url: item.url,
      image: { url: cacheBusted(item.thumbnailUrl!, item.discoveredAt) },
      fields: expect.arrayContaining([{ name: 'Viewers', value: '12', inline: true }, { name: 'Language', value: 'en', inline: true }]),
    });
    expect(queue.allowed_mentions).toEqual({ parse: [] });
    expect(cacheBusted('https://x/a.jpg', new Date(5))).toBe('https://x/a.jpg?v=5');
    expect(cacheBusted('https://x/a.jpg?s=1', new Date(5))).toBe('https://x/a.jpg?s=1&v=5');
    expect(shareMessage(item, 'Next Station is...').content).not.toContain('http');
  });
});

describe('moderation, tenant isolation', () => {
  beforeEach(async () => {
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    const b = await addGame(t.db, { ...NSI, keywords: [...NSI.keywords] }, 'ws-b');
    await t.db.workspaceGame.update({ where: { id: b.id }, data: { moderationChannelId: 'mod-b', streamChannelId: 'streams-b' } });
  });

  it("blocking a channel in one workspace leaves the other's items and future streams alone", async () => {
    const channel = stream();
    const mine = await record(channel);
    const theirs = await t.db.coverageItem.findFirstOrThrow({ where: { workspaceId: 'ws-b' } });
    const result = await moderate(t.db, mine, 'block', actor, clock);

    expect(result?.rule?.workspaceId).toBe('default');
    expect(result?.alsoBlocked).toEqual([]);
    expect((await getItem(t.db, theirs.id))?.status).toBe('pending');
    const later = await record({ ...channel, streamId: 'later' }, TITLE, 'ws-b');
    expect((await getItem(t.db, later))?.status).toBe('pending');
    expect((await getItem(t.db, await record({ ...channel, streamId: 'later2' })))?.status).toBe('blocked');
  });

  it("queues each workspace's item in its own moderation channel, and a click only counts there", async () => {
    await record(stream());
    const discord = fakeChannel();
    const publisher = publisherWith(discord.channel);
    await publisher.run();
    expect(discord.sent.map((m) => m.channelId).sort()).toEqual(['mod', 'mod-b']);

    const theirs = await t.db.coverageItem.findFirstOrThrow({ where: { workspaceId: 'ws-b' } });
    const deps = { store: createCoverageStore(t.db), publisher, channel: discord.channel, logger, now: () => clock };
    const click = { customId: `spotted:share:${theirs.id}`, channelId: 'mod', user: { id: '42', name: 'mod' } };
    expect((await handleModerationClick(click, deps)).reply).toMatchObject({ type: 'ephemeral' });
    expect((await getItem(t.db, theirs.id))?.status).toBe('pending');
  });
});
