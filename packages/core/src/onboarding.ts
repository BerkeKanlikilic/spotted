// The self-serve onboarding wizard: add a game → readiness → connect a Discord
// server → pick channels → send a test. Resumable: the step comes from what the workspace already
// has, so a workspace set up from the CLI only sees what is missing. Everything goes through the
// caller's WorkspaceScope (membership checked) and Discord facades (faked in tests).
import type { DiscordBotApi, DiscordChannel, UserGuild } from './discord/api.js';
import { moderationMessage, shareMessage } from './discord/messages.js';
import { canManageGuild, channelPermissions, isPrivateChannel, missingToPost } from './discord/permissions.js';
import type { TrackerWithGame } from './storage/games.js';
import type { ChannelSettings, WorkspaceScope } from './storage/tenant.js';

export type OnboardingStep = 'game' | 'readiness' | 'discord' | 'channels' | 'test' | 'done';

export interface OnboardingState {
  step: OnboardingStep;
  tracker: TrackerWithGame | null;
  guild: { id: string; name: string } | null;
  onboardedAt: Date | null;
}

/** Shares need somewhere to go: a channel per type, or one channel for all (the fallback). */
export const hasShareChannel = (t: Pick<TrackerWithGame, 'streamChannelId' | 'videoChannelId' | 'clipChannelId' | 'fallbackChannelId'>) =>
  Boolean(t.fallbackChannelId || (t.streamChannelId && t.videoChannelId && t.clipChannelId));

export async function onboardingState(scope: WorkspaceScope): Promise<OnboardingState> {
  const [workspace, tracker] = await Promise.all([scope.workspace(), scope.alertTracker()]);
  const guild = workspace.discordGuildId ? { id: workspace.discordGuildId, name: workspace.discordGuildName ?? 'Discord server' } : null;
  const base = { tracker, guild, onboardedAt: workspace.onboardedAt };
  if (!tracker) return { step: 'game', ...base };
  if (!tracker.game.readinessCheckedAt) return { step: 'readiness', ...base };
  // A workspace set up from the CLI has channels but no linked server: it still gets alerts.
  const channelsSet = Boolean(tracker.moderationChannelId && hasShareChannel(tracker));
  if (!guild && !channelsSet) return { step: 'discord', ...base };
  if (!channelsSet) return { step: 'channels', ...base };
  if (!workspace.onboardedAt) return { step: 'test', ...base };
  return { step: 'done', ...base };
}

export interface ServerChoice extends UserGuild {
  /** The bot is already in it: connecting needs no invite. */
  botPresent: boolean;
}

/** The user's servers they may add a bot to (owner, Administrator or Manage Server), bot-present first. */
export function serverChoices(userGuilds: readonly UserGuild[], botGuildIds: ReadonlySet<string>): ServerChoice[] {
  return userGuilds
    .filter(canManageGuild)
    .map((g) => ({ ...g, botPresent: botGuildIds.has(g.id) }))
    .sort((a, b) => Number(b.botPresent) - Number(a.botPresent) || a.name.localeCompare(b.name));
}

export type ConnectFailure = 'not-manager' | 'bot-missing' | 'taken';
export type ConnectResult =
  | { ok: true; guild: { id: string; name: string } }
  | { ok: false; reason: ConnectFailure; message: string };

/**
 * Links a server after checking, right now, that the user still manages it (their own Discord
 * token) and that the bot is in it (the bot's token). Another workspace's server is refused.
 */
export async function connectGuild(
  scope: WorkspaceScope,
  input: { guildId: string; userGuilds: readonly UserGuild[]; bot: DiscordBotApi },
): Promise<ConnectResult> {
  const mine = input.userGuilds.find((g) => g.id === input.guildId);
  if (!mine || !canManageGuild(mine)) {
    return { ok: false, reason: 'not-manager', message: 'You need the Manage Server permission on that server to connect it.' };
  }
  const guild = await input.bot.getGuild(input.guildId);
  if (!guild) return { ok: false, reason: 'bot-missing', message: 'The bot is not in that server yet. Add it, then check again.' };
  try {
    await scope.linkGuild({ id: guild.id, name: guild.name });
  } catch (err) {
    if (err instanceof Error && err.name === 'GuildTakenError') return { ok: false, reason: 'taken', message: err.message };
    throw err;
  }
  return { ok: true, guild: { id: guild.id, name: guild.name } };
}

export interface ChannelChoice {
  id: string;
  name: string;
  /** @everyone can't see it (a good home for the moderation queue). */
  private: boolean;
  /** Permissions the bot lacks there to post coverage (empty = it can post). */
  missing: string[];
}

/** The server's text channels with what the bot can do in each. */
export async function channelChoices(bot: DiscordBotApi, guildId: string): Promise<ChannelChoice[]> {
  const [guild, channels, roleIds, botId] = await Promise.all([bot.getGuild(guildId), bot.listChannels(guildId), bot.botRoleIds(guildId), bot.botUserId()]);
  if (!guild) return [];
  const context = { guildId, ownerId: guild.ownerId, roles: guild.roles };
  const member = { userId: botId, roleIds };
  return channels.map((c: DiscordChannel) => ({
    id: c.id,
    name: c.name,
    private: isPrivateChannel(guildId, c.overwrites),
    missing: missingToPost(channelPermissions(context, member, c.overwrites)),
  }));
}

export type SaveChannelsFailure = 'no-game' | 'no-guild' | 'bad-channel' | 'no-share';

export interface ChannelPick {
  moderation: string;
  /** One channel for every share… */
  all?: string;
  /** …or one per type. */
  streams?: string;
  videos?: string;
  clips?: string;
}

/** Saves the picked channels after checking each is a text channel of the workspace's linked server. */
export async function saveChannels(
  scope: WorkspaceScope,
  bot: DiscordBotApi,
  pick: ChannelPick,
): Promise<{ ok: true } | { ok: false; reason: SaveChannelsFailure; message: string }> {
  const [workspace, tracker] = await Promise.all([scope.workspace(), scope.alertTracker()]);
  if (!tracker) return { ok: false, reason: 'no-game', message: 'Add your game first.' };
  if (!workspace.discordGuildId) return { ok: false, reason: 'no-guild', message: 'Connect a Discord server first.' };
  const valid = new Set((await bot.listChannels(workspace.discordGuildId)).map((c) => c.id));
  const chosen = [pick.moderation, pick.all, pick.streams, pick.videos, pick.clips].filter((id): id is string => Boolean(id));
  if (chosen.some((id) => !valid.has(id))) return { ok: false, reason: 'bad-channel', message: 'Pick text channels of your connected server.' };
  if (!pick.all && !(pick.streams && pick.videos && pick.clips)) return { ok: false, reason: 'no-share', message: 'Pick a share channel for streams, videos and clips (or one for all).' };
  const settings: ChannelSettings = pick.all
    ? { moderationChannelId: pick.moderation, fallbackChannelId: pick.all, streamChannelId: null, videoChannelId: null, clipChannelId: null }
    : { moderationChannelId: pick.moderation, fallbackChannelId: null, streamChannelId: pick.streams!, videoChannelId: pick.videos!, clipChannelId: pick.clips! };
  await scope.updateTracker(tracker.id, settings);
  return { ok: true };
}

export interface TestResult {
  /** Channels that got the sample share, and the moderation channel that got the sample item. */
  sent: string[];
  /** `code` is set on our own refusals, which the dashboard translates; Discord's errors stay as they came. */
  failed: { channelId: string; error: string; code?: 'no-channels' | 'no-game' }[];
}

/**
 * Posts a sample share to every share channel and a real (test) pending item with working buttons
 * to the moderation channel — the worker handles the clicks like any other item. Onboarding is
 * done once everything arrived.
 */
export async function sendTestAlert(scope: WorkspaceScope, bot: DiscordBotApi, now = new Date()): Promise<TestResult> {
  const tracker = await scope.alertTracker();
  if (!tracker?.moderationChannelId || !hasShareChannel(tracker)) return { sent: [], failed: [{ channelId: '', error: 'Pick your channels first.', code: 'no-channels' }] };
  const result: TestResult = { sent: [], failed: [] };
  const attempt = async (channelId: string, post: () => Promise<void>) => {
    try {
      await post();
      result.sent.push(channelId);
    } catch (err) {
      result.failed.push({ channelId, error: err instanceof Error ? err.message.split('\n')[0]! : String(err) });
    }
  };

  const item = await scope.createTestItem(tracker.id, now);
  if (!item) return { sent: [], failed: [{ channelId: '', error: 'Game not found in this workspace.', code: 'no-game' }] };
  const moderationChannelId = tracker.moderationChannelId;
  await attempt(moderationChannelId, async () => {
    const { messageId } = await bot.send(moderationChannelId, moderationMessage(item, tracker.game.name));
    await scope.markModerationPosted(item.id, moderationChannelId, messageId);
  });
  const shareChannels = [...new Set([tracker.fallbackChannelId, tracker.streamChannelId, tracker.videoChannelId, tracker.clipChannelId])].filter(
    (id): id is string => Boolean(id),
  );
  for (const channelId of shareChannels) {
    const sample = { ...item, status: 'approved_shared' as const, moderatedBy: 'auto', shareChannelId: channelId };
    await attempt(channelId, async () => {
      await bot.send(channelId, shareMessage(sample, tracker.game.name));
    });
  }
  if (result.failed.length === 0) await scope.markOnboarded(now);
  return result;
}
