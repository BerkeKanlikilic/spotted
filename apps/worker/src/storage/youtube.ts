import { Prisma, type Db } from '@spotted/db';
import { initialStatus } from '@spotted/core/coverage';
import { findBlockRule } from '@spotted/core/storage/coverage';
import { toTrackedGame } from '@spotted/core/storage/games';
import type { Tracker } from '@spotted/core/types';
import type { VideoMatch } from '@spotted/core/video-matcher';
import { channelUrl, videoUrl, type YouTubeVideo } from '../providers/youtube.js';
import type { YouTubeGame, YouTubeStore } from '../youtube/watcher.js';

const PLATFORM = 'youtube';
/** What replaces YouTube API data once the video is gone (it may not be kept). */
export const REMOVED = { title: '[video no longer on YouTube]', creatorName: '[YouTube channel]' } as const;

/**
 * Games actively tracked by a workspace whose plan includes YouTube, with those trackers only. A
 * game is searched once for all of them, as often as the most frequent plan allows.
 */
export async function listYouTubeGames(db: Db): Promise<YouTubeGame[]> {
  const onYouTube = { isActive: true, workspace: { plan: { sources: { has: PLATFORM } } } };
  const games = await db.game.findMany({
    where: { trackers: { some: onYouTube } },
    include: { trackers: { where: onYouTube, include: { workspace: { include: { plan: true } } }, orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  });
  return games.map((g) => ({
    ...toTrackedGame(g),
    steamAppId: g.steamAppId,
    youtubeSearchedAt: g.youtubeSearchedAt,
    searchIntervalHours: Math.min(...g.trackers.map((t) => t.workspace.plan.youtubeSearchIntervalHours)),
  }));
}

async function upsertChannel(db: Db, video: Pick<YouTubeVideo, 'channelId' | 'channelTitle'>): Promise<string> {
  const profile = { displayName: video.channelTitle || video.channelId, url: channelUrl(video.channelId) };
  const creator = await db.creator.upsert({
    where: { platform_platformId: { platform: PLATFORM, platformId: video.channelId } },
    create: { platform: PLATFORM, platformId: video.channelId, ...profile },
    update: profile,
    select: { id: true },
  });
  return creator.id;
}

/**
 * The coverage item of one video for one tracker (created once; search and feeds may both find
 * it). Videos are moderated (no category to trust); a video from a channel the workspace blocked
 * is kept as `blocked`.
 */
export async function recordVideoCoverage(
  db: Db,
  game: Pick<YouTubeGame, 'id'>,
  tracker: Pick<Tracker, 'id' | 'workspaceId' | 'policy'>,
  video: YouTubeVideo,
  match: VideoMatch,
  now: Date,
  attempt = 1,
): Promise<{ isNew: boolean; status: string }> {
  const key = { workspaceId: tracker.workspaceId, gameId: game.id, platform: PLATFORM, externalId: video.id };
  const existing = await db.coverageItem.findUnique({ where: { workspaceId_gameId_platform_externalId: key }, select: { status: true } });
  if (existing) return { isNew: false, status: existing.status };

  const rule = await findBlockRule(db, tracker.workspaceId, PLATFORM, video.channelId);
  const status = initialStatus(match.source, rule !== null, tracker.policy);
  try {
    const creatorId = await upsertChannel(db, video);
    await db.coverageItem.create({
      data: {
        ...key,
        workspaceGameId: tracker.id,
        type: video.live ? 'stream' : 'video',
        creatorId,
        url: videoUrl(video.id),
        title: video.title,
        creatorName: video.channelTitle,
        thumbnailUrl: video.thumbnailUrl,
        viewers: video.views,
        language: video.language,
        publishedAt: video.publishedAt,
        matchSource: match.source,
        matchedKeyword: match.keyword,
        needsModeration: match.needsModeration,
        status,
        ...(status === 'blocked' && { moderatedBy: `rule:${rule!.id}`, moderatedAt: now }),
        discoveredAt: now,
        apiFetchedAt: now,
      },
    });
    return { isNew: true, status };
  } catch (err) {
    const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
    if (unique && attempt < 3) return recordVideoCoverage(db, game, tracker, video, match, now, attempt + 1);
    throw err;
  }
}

export async function getQuota(db: Db, key: string): Promise<{ searches: number; units: number }> {
  const row = await db.apiQuota.findUnique({ where: { id: key } });
  return { searches: row?.searches ?? 0, units: row?.units ?? 0 };
}

export async function addQuota(db: Db, key: string, use: { searches?: number; units?: number }): Promise<void> {
  const searches = use.searches ?? 0;
  const units = use.units ?? 0;
  await db.apiQuota.upsert({
    where: { id: key },
    create: { id: key, searches, units },
    update: { searches: { increment: searches }, units: { increment: units } },
  });
}

/** Watched channels whose feed was last read at or before `before` (never-read first). */
export function listFeedsDue(db: Db, before: Date, limit: number) {
  return db.creator.findMany({
    where: { platform: PLATFORM, rssWatched: true, OR: [{ rssCheckedAt: null }, { rssCheckedAt: { lte: before } }] },
    orderBy: { rssCheckedAt: { sort: 'asc', nulls: 'first' } },
    select: { id: true, platformId: true, displayName: true, rssCheckedAt: true },
    take: limit,
  });
}

export async function markFeedChecked(db: Db, creatorId: string, at: Date, channelTitle?: string): Promise<void> {
  await db.creator.update({
    where: { id: creatorId },
    data: { rssCheckedAt: at, ...(channelTitle && { displayName: channelTitle }) },
  });
}

/** Adds a channel to the feed watchlist (or removes it). */
export async function setWatched(db: Db, channelId: string, channelTitle: string, watched: boolean): Promise<void> {
  await db.creator.upsert({
    where: { platform_platformId: { platform: PLATFORM, platformId: channelId } },
    create: { platform: PLATFORM, platformId: channelId, displayName: channelTitle || channelId, url: channelUrl(channelId), rssWatched: watched },
    update: { rssWatched: watched, ...(channelTitle && { displayName: channelTitle }) },
  });
}

/** Video ids whose stored API data was fetched at or before `before` (and isn't removed yet). */
export async function listStaleVideos(db: Db, before: Date, limit: number): Promise<string[]> {
  const rows = await db.coverageItem.findMany({
    where: { platform: PLATFORM, apiDataRemovedAt: null, OR: [{ apiFetchedAt: null }, { apiFetchedAt: { lte: before } }] },
    select: { externalId: true },
    distinct: ['externalId'],
    orderBy: { externalId: 'asc' },
    take: limit,
  });
  return rows.map((r) => r.externalId);
}

/**
 * Applies a refresh of `ids`: found videos get today's title, channel name, thumbnail and views;
 * missing ones (deleted / private) lose their API data — only ids and our own labels stay.
 */
export async function applyRefresh(db: Db, ids: readonly string[], found: readonly YouTubeVideo[], now: Date): Promise<{ refreshed: number; removed: number }> {
  const byId = new Map(found.map((v) => [v.id, v]));
  let refreshed = 0;
  let removed = 0;
  for (const id of ids) {
    const video = byId.get(id);
    if (video) {
      await upsertChannel(db, video);
      const { count } = await db.coverageItem.updateMany({
        where: { platform: PLATFORM, externalId: id },
        data: { title: video.title, creatorName: video.channelTitle, thumbnailUrl: video.thumbnailUrl, viewers: video.views, apiFetchedAt: now },
      });
      refreshed += count;
    } else {
      const { count } = await db.coverageItem.updateMany({
        where: { platform: PLATFORM, externalId: id, apiDataRemovedAt: null },
        data: { ...REMOVED, thumbnailUrl: null, viewers: null, language: null, apiDataRemovedAt: now },
      });
      removed += count;
    }
  }
  return { refreshed, removed };
}

/** YouTube channel names not refreshed for `before`: replaced by a placeholder (the id stays). */
export async function scrubStaleChannels(db: Db, before: Date): Promise<number> {
  const { count } = await db.creator.updateMany({
    where: { platform: PLATFORM, lastSeenAt: { lte: before }, NOT: { displayName: REMOVED.creatorName } },
    data: { displayName: REMOVED.creatorName },
  });
  return count;
}

export function createYouTubeStore(db: Db): YouTubeStore {
  return {
    listGames: () => listYouTubeGames(db),
    markSearched: async (gameId, at) => {
      await db.game.update({ where: { id: gameId }, data: { youtubeSearchedAt: at } });
    },
    getQuota: (key) => getQuota(db, key),
    addQuota: (key, use) => addQuota(db, key, use),
    recordVideo: (game, tracker, video, match, now) => recordVideoCoverage(db, game, tracker, video, match, now),
    listFeedsDue: async (before, limit) =>
      (await listFeedsDue(db, before, limit)).map((c) => ({ creatorId: c.id, channelId: c.platformId, rssCheckedAt: c.rssCheckedAt })),
    markFeedChecked: (creatorId, at, channelTitle) => markFeedChecked(db, creatorId, at, channelTitle),
    listStaleVideos: (before, limit) => listStaleVideos(db, before, limit),
    applyRefresh: (ids, found, now) => applyRefresh(db, ids, found, now),
    scrubStaleChannels: (before) => scrubStaleChannels(db, before),
  };
}
