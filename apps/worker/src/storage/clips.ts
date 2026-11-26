import { Prisma, type Db } from '@spotted/db';
import { APPROVED, initialStatus, type CoverageStatus } from '@spotted/core/coverage';
import { findBlockRule } from '@spotted/core/storage/coverage';
import { toTrackedGame, toTracker } from '@spotted/core/storage/games';
import type { Tracker } from '@spotted/core/types';
import type { ClipGame, ClipStore, ClipStream } from '../clips/watcher.js';
import type { TwitchClip } from '../providers/twitch.js';

const PLATFORM = 'twitch';
const ON_TWITCH = { isActive: true, workspace: { plan: { sources: { has: PLATFORM } } } };

/** Games with a Twitch category, tracked by a workspace whose plan includes Twitch (those trackers only). */
export async function listClipGames(db: Db): Promise<ClipGame[]> {
  const games = await db.game.findMany({
    where: { twitchCategoryId: { not: null }, trackers: { some: ON_TWITCH } },
    include: { trackers: { where: ON_TWITCH, orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  });
  return games.map((g) => ({ ...toTrackedGame(g), twitchCategoryId: g.twitchCategoryId!, clipsCheckedAt: g.clipsCheckedAt }));
}

export async function listClipStreams(db: Db, since: Date, checkedBefore: Date, limit: number): Promise<ClipStream[]> {
  const items = await db.coverageItem.findMany({
    where: {
      type: 'stream',
      platform: PLATFORM,
      isTest: false,
      status: { in: [...APPROVED] },
      publishedAt: { gte: since },
      game: { twitchCategoryId: null },
      workspaceGame: ON_TWITCH,
      OR: [{ clipsCheckedAt: null }, { clipsCheckedAt: { lt: checkedBefore } }],
    },
    include: { creator: { select: { platformId: true } }, sighting: { select: { lastSeenAt: true } }, workspaceGame: true },
    orderBy: [{ clipsCheckedAt: { sort: 'asc', nulls: 'first' } }, { publishedAt: 'desc' }],
    take: limit,
  });
  return items.map((i) => ({
    itemId: i.id,
    gameId: i.gameId,
    tracker: toTracker(i.workspaceGame),
    broadcasterId: i.creator.platformId,
    startedAt: i.publishedAt,
    lastSeenAt: i.sighting?.lastSeenAt ?? i.publishedAt,
  }));
}

/** Twitch logins are ASCII: a display name that isn't can't be turned into a channel URL. */
const channelUrl = (clip: TwitchClip) => (/^\w+$/.test(clip.broadcasterName) ? `https://www.twitch.tv/${clip.broadcasterName.toLowerCase()}` : clip.url);

/**
 * The coverage item of one clip for one tracker, a snapshot taken once (clips get deleted). A
 * category clip follows the tracker's auto-approve setting; one from a stream's time window may be
 * another game, so it is moderated. A clip of a channel the workspace blocked is kept as `blocked`.
 */
export async function recordClipCoverage(
  db: Db,
  gameId: string,
  tracker: Tracker,
  clip: TwitchClip,
  source: 'category' | 'creator_stream',
  now: Date,
): Promise<boolean> {
  const key = { workspaceId: tracker.workspaceId, gameId, platform: PLATFORM, externalId: clip.id };
  const existing = await db.coverageItem.findUnique({ where: { workspaceId_gameId_platform_externalId: key }, select: { id: true } });
  if (existing) return false;

  const rule = await findBlockRule(db, tracker.workspaceId, PLATFORM, clip.broadcasterId);
  const status: CoverageStatus = initialStatus(source, rule !== null, tracker.policy);
  try {
    const creator = await db.creator.upsert({
      where: { platform_platformId: { platform: PLATFORM, platformId: clip.broadcasterId } },
      create: { platform: PLATFORM, platformId: clip.broadcasterId, displayName: clip.broadcasterName, url: channelUrl(clip), language: clip.language },
      update: {},
      select: { id: true },
    });
    await db.coverageItem.create({
      data: {
        ...key,
        workspaceGameId: tracker.id,
        type: 'clip',
        creatorId: creator.id,
        url: clip.url,
        title: clip.title,
        creatorName: clip.broadcasterName,
        thumbnailUrl: clip.thumbnailUrl || null,
        viewers: clip.views,
        language: clip.language,
        publishedAt: clip.createdAt,
        matchSource: source,
        status,
        ...(status === 'blocked' && { moderatedBy: `rule:${rule!.id}`, moderatedAt: now }),
        ...(status === 'auto_approved' && { moderatedBy: 'auto', moderatedAt: now }),
        discoveredAt: now,
      },
    });
    return true;
  } catch (err) {
    // Old and new deploys overlap for a moment: the other one created it first.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
    throw err;
  }
}

export function createClipStore(db: Db): ClipStore {
  return {
    listGames: () => listClipGames(db),
    listStreams: (since, checkedBefore, limit) => listClipStreams(db, since, checkedBefore, limit),
    recordClip: (gameId: string, tracker: Tracker, clip, source, now) => recordClipCoverage(db, gameId, tracker, clip, source, now),
    markGameChecked: async (gameId, at) => {
      await db.game.update({ where: { id: gameId }, data: { clipsCheckedAt: at } });
    },
    markStreamChecked: async (itemId, at) => {
      await db.coverageItem.update({ where: { id: itemId }, data: { clipsCheckedAt: at } });
    },
  };
}
