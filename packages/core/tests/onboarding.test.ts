import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import type { DiscordBotApi, DiscordChannel, DiscordGuild, UserGuild } from '../src/discord/api.js';
import type { OutgoingMessage } from '../src/discord/messages.js';
import { PERMISSION } from '../src/discord/permissions.js';
import {
  channelChoices,
  connectGuild,
  onboardingState,
  saveChannels,
  sendTestAlert,
  serverChoices,
} from '../src/onboarding.js';
import { addGame } from '../src/storage/games.js';
import { workspaceScope, type WorkspaceScope } from '../src/storage/tenant.js';

const t = useTestDb();
const SERVER = '1290000000000000100';
const GAME = { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' } as const;
const userGuild = (id: string, permissions: bigint, owner = false): UserGuild => ({ id, name: `Server ${id}`, icon: null, owner, permissions: permissions.toString() });

/** A fake Discord: one server with a public #general, a private #moderation and a channel the bot can't post in. */
function fakeBot(): DiscordBotApi & { sent: { channelId: string; message: OutgoingMessage }[]; failOn: Set<string>; guilds: Map<string, DiscordGuild> } {
  const everyone = (deny: bigint) => ({ id: SERVER, type: 0 as const, allow: '0', deny: deny.toString() });
  const channels: DiscordChannel[] = [
    { id: 'general', name: 'general', position: 0, parentId: null, overwrites: [] },
    { id: 'moderation', name: 'moderation', position: 1, parentId: null, overwrites: [everyone(PERMISSION.VIEW_CHANNEL), { id: 'bot', type: 1, allow: PERMISSION.VIEW_CHANNEL.toString(), deny: '0' }] },
    { id: 'announcements', name: 'announcements', position: 2, parentId: null, overwrites: [everyone(PERMISSION.SEND_MESSAGES)] },
  ];
  const sent: { channelId: string; message: OutgoingMessage }[] = [];
  const failOn = new Set<string>();
  const guilds = new Map<string, DiscordGuild>([
    [SERVER, { id: SERVER, name: 'Fresh Server', icon: null, ownerId: 'someone', roles: [{ id: SERVER, permissions: (PERMISSION.VIEW_CHANNEL | PERMISSION.SEND_MESSAGES | PERMISSION.EMBED_LINKS).toString() }] }],
  ]);
  return {
    sent,
    failOn,
    guilds,
    botUserId: async () => 'bot',
    getGuild: async (id) => guilds.get(id) ?? null,
    listChannels: async (id) => (guilds.has(id) ? channels : []),
    botRoleIds: async () => [],
    guildIds: async () => new Set(guilds.keys()),
    edit: async () => undefined,
    send: async (channelId, message) => {
      if (failOn.has(channelId)) throw new Error('DiscordAPIError[50013]: Missing Permissions');
      sent.push({ channelId, message });
      return { messageId: `m${sent.length}` };
    },
  };
}

let scope: WorkspaceScope;
beforeEach(async () => {
  await t.db.user.create({ data: { id: 'dev', name: 'Dev', email: 'dev@discord.placeholder.invalid' } });
  const ws = await t.db.workspace.create({ data: { name: "Dev's workspace", planId: 'free' } });
  await t.db.membership.create({ data: { userId: 'dev', workspaceId: ws.id } });
  scope = await workspaceScope(t.db, 'dev', ws.id);
});

describe('onboarding', () => {
  it('walks a new workspace through game → readiness → discord → channels → test → done', async () => {
    const bot = fakeBot();
    expect((await onboardingState(scope)).step).toBe('game');

    const tracker = await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    expect((await onboardingState(scope)).step).toBe('readiness');
    await t.db.game.update({ where: { id: tracker.gameId }, data: { readinessCheckedAt: new Date() } });
    expect((await onboardingState(scope)).step).toBe('discord');

    const connected = await connectGuild(scope, { guildId: SERVER, userGuilds: [userGuild(SERVER, PERMISSION.MANAGE_GUILD)], bot });
    expect(connected).toEqual({ ok: true, guild: { id: SERVER, name: 'Fresh Server' } });
    expect((await onboardingState(scope)).step).toBe('channels');

    expect(await saveChannels(scope, bot, { moderation: 'moderation', all: 'general' })).toEqual({ ok: true });
    expect((await onboardingState(scope)).step).toBe('test');

    const result = await sendTestAlert(scope, bot, new Date('2026-10-19T12:00:00Z'));
    expect(result).toEqual({ sent: ['moderation', 'general'], failed: [] });
    const [queue, share] = bot.sent;
    expect(queue?.message.components[0]?.components.map((b) => b.label)).toEqual(['Approve & Share', 'Approve Silently', 'Reject', 'Block']);
    expect(share?.message.components).toEqual([]);
    const item = await t.db.coverageItem.findFirstOrThrow();
    expect(item).toMatchObject({ isTest: true, status: 'pending', moderationChannelId: 'moderation', moderationMessageId: 'm1', claimedAt: null });
    expect((await onboardingState(scope)).step).toBe('done');
  });

  it('only fills what a CLI-configured workspace is missing (channels but no linked server)', async () => {
    const tracker = await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    await t.db.game.update({ where: { id: tracker.gameId }, data: { readinessCheckedAt: new Date() } });
    await scope.updateTracker(tracker.id, { moderationChannelId: 'mod', fallbackChannelId: 'coverage' });
    expect((await onboardingState(scope)).step).toBe('test');
  });

  it('offers only servers the user manages, the ones with the bot first', () => {
    const choices = serverChoices(
      [userGuild('a', 0n), userGuild('b', PERMISSION.MANAGE_GUILD), userGuild('c', 0n, true), userGuild('d', PERMISSION.ADMINISTRATOR)],
      new Set(['d']),
    );
    expect(choices.map((c) => [c.id, c.botPresent])).toEqual([
      ['d', true],
      ['b', false],
      ['c', false],
    ]);
  });

  it('refuses a server the user does not manage, one without the bot, and one linked to another workspace', async () => {
    const bot = fakeBot();
    expect(await connectGuild(scope, { guildId: SERVER, userGuilds: [userGuild(SERVER, 0n)], bot })).toMatchObject({ ok: false, reason: 'not-manager' });
    expect(await connectGuild(scope, { guildId: SERVER, userGuilds: [], bot })).toMatchObject({ ok: false, reason: 'not-manager' });
    bot.guilds.delete(SERVER);
    expect(await connectGuild(scope, { guildId: SERVER, userGuilds: [userGuild(SERVER, 0n, true)], bot })).toMatchObject({ ok: false, reason: 'bot-missing' });

    const other = fakeBot();
    await t.db.workspace.update({ where: { id: 'default' }, data: { discordGuildId: SERVER } });
    expect(await connectGuild(scope, { guildId: SERVER, userGuilds: [userGuild(SERVER, 0n, true)], bot: other })).toMatchObject({ ok: false, reason: 'taken' });
    expect((await scope.workspace()).discordGuildId).toBeNull();
  });

  it("shows which channels are private and where the bot can't post", async () => {
    expect(await channelChoices(fakeBot(), SERVER)).toEqual([
      { id: 'general', name: 'general', private: false, missing: [] },
      { id: 'moderation', name: 'moderation', private: true, missing: [] },
      { id: 'announcements', name: 'announcements', private: false, missing: ['Send Messages'] },
    ]);
  });

  it("only saves channels of the workspace's own server, one for all or one per type", async () => {
    const bot = fakeBot();
    await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    expect(await saveChannels(scope, bot, { moderation: 'moderation', all: 'general' })).toMatchObject({ ok: false, message: /Connect a Discord server/ });
    await scope.linkGuild({ id: SERVER, name: 'Fresh Server' });
    expect(await saveChannels(scope, bot, { moderation: 'elsewhere', all: 'general' })).toMatchObject({ ok: false, message: /connected server/ });
    expect(await saveChannels(scope, bot, { moderation: 'moderation', streams: 'general' })).toMatchObject({ ok: false, message: /share channel/ });
    expect(await saveChannels(scope, bot, { moderation: 'moderation', streams: 'general', videos: 'general', clips: 'announcements' })).toEqual({ ok: true });
    expect(await scope.alertTracker()).toMatchObject({ streamChannelId: 'general', videoChannelId: 'general', clipChannelId: 'announcements', fallbackChannelId: null });
  });

  it('stays unfinished when a test message could not be posted', async () => {
    const bot = fakeBot();
    const tracker = await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    await scope.linkGuild({ id: SERVER, name: 'Fresh Server' });
    await scope.updateTracker(tracker.id, { moderationChannelId: 'moderation', fallbackChannelId: 'announcements' });
    bot.failOn.add('announcements');
    const result = await sendTestAlert(scope, bot);
    expect(result.sent).toEqual(['moderation']);
    expect(result.failed).toMatchObject([{ channelId: 'announcements', error: /Missing Permissions/ }]);
    expect((await scope.workspace()).onboardedAt).toBeNull();
  });
});

describe('workspace scope writes (tenant isolation)', () => {
  it("never touches another workspace's tracker or items", async () => {
    const theirs = await addGame(t.db, { ...GAME, keywords: [...GAME.keywords] }, 'default');
    expect(await scope.updateTracker(theirs.id, { moderationChannelId: 'mine' })).toBeNull();
    expect(await scope.createTestItem(theirs.id)).toBeNull();
    expect((await t.db.workspaceGame.findUniqueOrThrow({ where: { id: theirs.id } })).moderationChannelId).toBeNull();

    const other = await t.db.workspace.create({ data: { name: 'Other', planId: 'free' } });
    await t.db.user.create({ data: { id: 'other', name: 'Other', email: 'o@discord.placeholder.invalid' } });
    await t.db.membership.create({ data: { userId: 'other', workspaceId: other.id } });
    const otherScope = await workspaceScope(t.db, 'other', other.id);
    const mine = await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    const item = await scope.createTestItem(mine.id);
    expect(await otherScope.markModerationPosted(item!.id, 'x', 'y')).toBe(false);
    expect(await otherScope.getItem(item!.id)).toBeNull();
    expect((await otherScope.listTrackers()).length).toBe(0);
  });
});

describe('word lists from the wizard', () => {
  it('cleans and dedupes keywords and aliases, scoped to the workspace', async () => {
    const tracker = await scope.addGame({ ...GAME, keywords: [...GAME.keywords] });
    const saved = await scope.setWordLists(tracker.id, { keywords: [' Next  Station is ', 'next-station is', 'nextstationis'], aliases: ['', 'train game'] });
    expect(saved).toMatchObject({ keywords: ['Next Station is', 'nextstationis'], aliases: ['train game'] });
    await expect(scope.setWordLists(tracker.id, { keywords: ['...'] })).rejects.toThrow(/at least one keyword/);
    const theirs = await addGame(t.db, { steamAppId: 1, name: 'Other', keywords: ['other'], mode: 'observe' }, 'research');
    expect(await scope.setWordLists(theirs.id, { aliases: ['x'] })).toBeNull();
  });
});
