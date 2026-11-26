// The one door from a signed-in user to workspace data. `workspaceScope` checks the membership
// once; everything it returns is scoped to that workspace, so a route handler or server action
// never runs an unscoped query. Another workspace's id is indistinguishable from a missing one.
import { Prisma, type BlockRule, type Db, type MemberRole, type Membership, type Workspace } from '@spotted/db';
import type { Actor, ModerationAction } from '../coverage.js';
import { testItemTitle } from '../discord/messages.js';
import { normalize } from '../matcher.js';
import type { TwitchCatalog } from '../platforms/twitch-catalog.js';
import { getItem, listBlockRules, moderate, removeBlockRule, type BlockRuleListing, type ItemWithGame, type ModerationResult } from './coverage.js';
import { countPending, coverageStats, exportCoverageCsv, listCoverage, type CoverageFilter, type CoveragePage, type CoverageStats } from './dashboard.js';
import {
  addGame,
  listTrackers,
  assertWordLimits,
  setWordLists,
  updateGameSettings,
  wordLimits,
  type GameSettings,
  type NewGame,
  type TrackerListing,
  type TrackerWithGame,
  type WordLimits,
  type WordList,
} from './games.js';
import { assertNewWords } from './word-rules.js';

export class ForbiddenError extends Error {
  override name = 'ForbiddenError';
}

/** The Discord server is already linked to another workspace (one workspace per server). */
export class GuildTakenError extends Error {
  override name = 'GuildTakenError';
}

/** Where a workspace's coverage goes; null clears a channel. */
export interface ChannelSettings {
  moderationChannelId: string | null;
  streamChannelId: string | null;
  videoChannelId: string | null;
  clipChannelId: string | null;
  fallbackChannelId: string | null;
}

export interface WorkspaceScope {
  readonly workspaceId: string;
  readonly role: MemberRole;
  workspace(): Promise<Workspace>;
  /** The workspace's coverage item; null when missing or another workspace's. */
  getItem(itemId: string): Promise<ItemWithGame | null>;
  /** `moderate()` on one of the workspace's own items; null when missing or another workspace's. */
  moderate(itemId: string, action: ModerationAction, actor: Actor, now?: Date): Promise<ModerationResult | null>;
  /** The workspace's coverage, newest first (onboarding's test items left out). */
  listCoverage(filter?: CoverageFilter, page?: { cursor?: string; take?: number }): Promise<CoveragePage>;
  countPending(): Promise<number>;
  /** Approved coverage only. */
  stats(filter?: Pick<CoverageFilter, 'trackerId' | 'from' | 'to'>): Promise<CoverageStats>;
  /** Approved coverage as CSV. */
  exportCsv(filter?: Omit<CoverageFilter, 'status'>): Promise<string>;
  listBlockRules(): Promise<BlockRuleListing[]>;
  /** Unblocks a channel; null for another workspace's rule. Items already blocked stay blocked. */
  removeBlockRule(ruleId: string): Promise<BlockRule | null>;
  /** The games this workspace tracks. */
  listTrackers(): Promise<TrackerListing[]>;
  /** The workspace's alert game (the free plan has one), or null. */
  alertTracker(): Promise<TrackerWithGame | null>;
  /** Starts tracking a game in this workspace (plan limit checked). */
  addGame(game: NewGame): Promise<TrackerWithGame>;
  /** Settings of one of this workspace's trackers; null for another workspace's. */
  updateTracker(trackerId: string, settings: GameSettings): Promise<TrackerWithGame | null>;
  /** Replaces keywords / aliases / reject words of one of this workspace's trackers; null for another's. Added words must pass the matching rules (word-rules.ts). */
  setWordLists(trackerId: string, lists: Partial<Record<WordList, readonly string[]>>, catalog?: Pick<TwitchCatalog, 'byNames'>): Promise<TrackerWithGame | null>;
  /** The same checks for a game not added yet. */
  checkWords(gameName: string, lists: { keywords: readonly string[]; aliases: readonly string[] }, catalog?: Pick<TwitchCatalog, 'byNames'>): Promise<void>;
  /** The plan's list sizes (null: no limit). */
  wordLimits(): Promise<WordLimits | null>;
  /** Links the workspace's Discord server; GuildTakenError if another workspace has it. */
  linkGuild(guild: { id: string; name: string }): Promise<Workspace>;
  /** Onboarding's sample pending item (`isTest`), claimed so the worker doesn't post it too. */
  createTestItem(trackerId: string, now?: Date): Promise<ItemWithGame | null>;
  /** The item's moderation message was posted (scoped; clears the claim). */
  markModerationPosted(itemId: string, channelId: string, messageId: string): Promise<boolean>;
  markOnboarded(now?: Date): Promise<void>;
  /** The language the bot posts in for this workspace. */
  setLanguage(language: string): Promise<void>;
}

export type MembershipWithWorkspace = Membership & {
  workspace: Pick<Workspace, 'id' | 'name' | 'kind' | 'discordGuildId' | 'discordGuildName'>;
};

/** Workspaces the user belongs to, oldest first (the first is their default). */
export function listMemberships(db: Db, userId: string): Promise<MembershipWithWorkspace[]> {
  return db.membership.findMany({
    where: { userId },
    include: { workspace: { select: { id: true, name: true, kind: true, discordGuildId: true, discordGuildName: true } } },
    orderBy: { createdAt: 'asc' },
  });
}

/** Throws ForbiddenError unless the user is a member of the workspace. */
export async function workspaceScope(db: Db, userId: string, workspaceId: string): Promise<WorkspaceScope> {
  const membership = await db.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
  if (!membership) throw new ForbiddenError('Not a member of this workspace');
  return scopeFor(db, workspaceId, membership.role);
}

/** The test creator every onboarding sample item uses (a channel name nobody can have on Twitch). */
const TEST_CREATOR = { platform: 'twitch', platformId: 'spotted-test', displayName: 'Spotted (test)', url: 'https://www.twitch.tv/directory' };

function scopeFor(db: Db, workspaceId: string, role: MemberRole): WorkspaceScope {
  const own = async (itemId: string) => {
    const item = await getItem(db, itemId);
    return item?.workspaceId === workspaceId ? item : null;
  };
  const ownTracker = (trackerId: string) => db.workspaceGame.findFirst({ where: { id: trackerId, workspaceId }, include: { game: true } });

  return {
    workspaceId,
    role,
    workspace: () => db.workspace.findUniqueOrThrow({ where: { id: workspaceId } }),
    getItem: own,
    moderate: async (itemId, action, actor, now = new Date()) => ((await own(itemId)) ? moderate(db, itemId, action, actor, now) : null),
    listCoverage: (filter, page) => listCoverage(db, workspaceId, filter, page),
    countPending: () => countPending(db, workspaceId),
    stats: (filter) => coverageStats(db, workspaceId, filter),
    exportCsv: (filter) => exportCoverageCsv(db, workspaceId, filter),
    listBlockRules: () => listBlockRules(db, workspaceId),
    removeBlockRule: (ruleId) => removeBlockRule(db, workspaceId, ruleId),
    listTrackers: () => listTrackers(db, workspaceId),
    alertTracker: () =>
      db.workspaceGame.findFirst({ where: { workspaceId, mode: 'alert' }, include: { game: true }, orderBy: { createdAt: 'asc' } }),
    addGame: (game) => addGame(db, game, workspaceId),
    updateTracker: async (trackerId, settings) => ((await ownTracker(trackerId)) ? updateGameSettings(db, trackerId, settings) : null),
    setWordLists: async (trackerId, lists, catalog) => {
      const tracker = await ownTracker(trackerId);
      if (!tracker) return null;
      const added = (next: readonly string[] | undefined, current: readonly string[]) => {
        const known = new Set(current.map(normalize));
        return (next ?? []).filter((w) => normalize(w) !== '' && !known.has(normalize(w)));
      };
      await assertNewWords(db, tracker.game.name, { keywords: added(lists.keywords, tracker.keywords), aliases: added(lists.aliases, tracker.aliases) }, catalog);
      return setWordLists(db, trackerId, lists);
    },
    checkWords: async (gameName, lists, catalog) => {
      await assertWordLimits(db, workspaceId, lists);
      await assertNewWords(db, gameName, lists, catalog);
    },
    wordLimits: () => wordLimits(db, workspaceId),
    linkGuild: async (guild) => {
      const taken = () => new GuildTakenError('This Discord server is already connected to another Spotted workspace.');
      if (await db.workspace.findFirst({ where: { discordGuildId: guild.id, id: { not: workspaceId } }, select: { id: true } })) throw taken();
      try {
        return await db.workspace.update({ where: { id: workspaceId }, data: { discordGuildId: guild.id, discordGuildName: guild.name } });
      } catch (err) {
        // Two workspaces linking the same server at once: the unique index decides.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw taken();
        throw err;
      }
    },
    createTestItem: async (trackerId, now = new Date()) => {
      const tracker = await ownTracker(trackerId);
      if (!tracker) return null;
      const { language } = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { language: true } });
      const creator = await db.creator.upsert({
        where: { platform_platformId: { platform: TEST_CREATOR.platform, platformId: TEST_CREATOR.platformId } },
        create: TEST_CREATOR,
        update: {},
      });
      const item = await db.coverageItem.create({
        data: {
          workspaceId,
          gameId: tracker.gameId,
          workspaceGameId: tracker.id,
          platform: 'twitch',
          type: 'stream',
          externalId: `test-${now.getTime()}`,
          creatorId: creator.id,
          url: 'https://www.twitch.tv/directory',
          title: testItemTitle(language, tracker.game.name),
          creatorName: TEST_CREATOR.displayName,
          viewers: 42,
          peakViewers: 42,
          language,
          publishedAt: now,
          matchSource: 'title',
          matchedKeyword: tracker.keywords[0] ?? null,
          status: 'pending',
          isTest: true,
          claimedAt: now, // the worker's publisher skips it; the wizard posts it
          discoveredAt: now,
        },
      });
      return getItem(db, item.id);
    },
    markModerationPosted: async (itemId, channelId, messageId) => {
      const { count } = await db.coverageItem.updateMany({
        where: { id: itemId, workspaceId },
        data: { moderationChannelId: channelId, moderationMessageId: messageId, claimedAt: null },
      });
      return count === 1;
    },
    markOnboarded: async (now = new Date()) => {
      await db.workspace.update({ where: { id: workspaceId }, data: { onboardedAt: now } });
    },
    setLanguage: async (language) => {
      await db.workspace.update({ where: { id: workspaceId }, data: { language } });
    },
  };
}
