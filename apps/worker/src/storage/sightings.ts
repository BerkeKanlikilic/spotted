import { Prisma, type Db } from '@spotted/db';
import type { CoverageStatus } from '@spotted/core/coverage';
import { recordStreamCoverage } from '@spotted/core/storage/coverage';
import { listActiveGames, saveCategories } from '@spotted/core/storage/games';
import type { LiveStream } from '@spotted/core/types';
import type { PollerStore, SightingMatch } from '../core/poller.js';

/**
 * A stream seen again is written only if something changed (peak viewers, title now matching,
 * moved into the game's category) or `lastSeenAt` is this old — every stream of every game is
 * seen each cycle, and most of those polls change nothing.
 */
const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;
/** Distinct titles kept per sighting; a stream retitled more often than this keeps its first ones. */
const MAX_TITLES = 20;

export function createPollerStore(db: Db, now: () => Date = () => new Date()): PollerStore {
  return {
    listActiveGames: () => listActiveGames(db),
    saveCategories: (gameId, found, checkedAt) => saveCategories(db, gameId, found, checkedAt),
    record: async (game, stream, match, targets) => {
      const at = now();
      const sighting = await recordSighting(db, game.id, stream, match, at);
      const coverage: CoverageStatus[] = [];
      for (const target of targets) {
        const item = await recordStreamCoverage(db, { gameId: game.id, tracker: target.tracker, sighting, stream, match: target.match }, at);
        if (item.isNew) coverage.push(item.status);
      }
      return { id: sighting.id, isNew: sighting.isNew, coverage };
    },
  };
}

async function upsertCreator(db: Db, stream: LiveStream): Promise<string> {
  const profile = {
    displayName: stream.channelName,
    url: stream.channelUrl,
    ...(stream.language && { language: stream.language }), // keep a known language
  };
  const creator = await db.creator.upsert({
    where: { platform_platformId: { platform: stream.platform, platformId: stream.channelId } },
    create: { platform: stream.platform, platformId: stream.channelId, ...profile },
    update: profile, // also bumps lastSeenAt (@updatedAt)
    select: { id: true },
  });
  return creator.id;
}

/**
 * Inserts the sighting unless (platform, streamId, game) already exists — then refreshes it
 * instead. `isNew` is false for a stream already recorded, including before a restart.
 * `titleMatches` only ever turns true, `matchSource` only ever upgrades to `category`, and a
 * title not seen before is appended to `titles`.
 */
export async function recordSighting(
  db: Db,
  gameId: string,
  stream: LiveStream,
  match: Pick<SightingMatch, 'source' | 'titleMatches'>,
  now: Date = new Date(),
  attempt = 1,
): Promise<{ id: string; isNew: boolean; creatorId: string }> {
  const key = { platform: stream.platform, streamId: stream.streamId, gameId };
  const existing = await db.sighting.findUnique({
    where: { platform_streamId_gameId: key },
    select: { id: true, creatorId: true, peakViewers: true, titleMatches: true, matchSource: true, lastSeenAt: true, titles: true },
  });

  if (existing) {
    const peak = stream.viewerCount > existing.peakViewers;
    const titleNowMatches = match.titleMatches && !existing.titleMatches;
    const nowInCategory = match.source === 'category' && existing.matchSource !== 'category';
    const newTitle = existing.titles.length < MAX_TITLES && !existing.titles.includes(stream.title);
    const stale = now.getTime() - existing.lastSeenAt.getTime() >= LAST_SEEN_REFRESH_MS;
    if (peak || titleNowMatches || nowInCategory || newTitle || stale) {
      await db.sighting.update({
        where: { id: existing.id },
        data: {
          lastSeenAt: now,
          ...(peak && { peakViewers: stream.viewerCount }),
          ...(titleNowMatches && { titleMatches: true }),
          ...(nowInCategory && { matchSource: 'category' }),
          ...(newTitle && { titles: { push: stream.title } }),
        },
      });
      if (stale) await upsertCreator(db, stream);
    }
    return { id: existing.id, isNew: false, creatorId: existing.creatorId };
  }

  try {
    const creatorId = await upsertCreator(db, stream);
    const created = await createSighting(db, key, creatorId, stream, match, now);
    return { id: created.id, isNew: true, creatorId };
  } catch (err) {
    // Another writer inserted the creator or sighting first (old and new deploys overlap for a
    // moment): look again, and it is a re-sight.
    const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
    if (unique && attempt < 3) return recordSighting(db, gameId, stream, match, now, attempt + 1);
    throw err;
  }
}

function createSighting(
  db: Db,
  key: { platform: string; streamId: string; gameId: string },
  creatorId: string,
  stream: LiveStream,
  match: Pick<SightingMatch, 'source' | 'titleMatches'>,
  now: Date,
) {
  return db.sighting.create({
    data: {
      ...key,
      creatorId,
      title: stream.title,
      titles: [stream.title],
      viewerCount: stream.viewerCount,
      peakViewers: stream.viewerCount,
      startedAt: stream.startedAt,
      matchSource: match.source,
      titleMatches: match.titleMatches,
      language: stream.language,
      categoryName: stream.categoryName,
      thumbnailUrl: stream.thumbnailUrl,
      firstSeenAt: now,
      lastSeenAt: now,
    },
    select: { id: true },
  });
}

