import { Prisma, type BlockRule, type CoverageItem, type Creator, type Db, type Game, type Workspace, type WorkspaceGame } from '@spotted/db';
import {
  ACTION_STATUS,
  actorLabel,
  initialStatus,
  type Actor,
  type CoverageMatchSource,
  type ModerationAction,
} from '../coverage.js';
import type { LiveStream, Tracker } from '../types.js';

/** A coverage item with its game, its workspace's tracker (channels, policy), its creator and the language the bot posts in. */
export type ItemWithGame = CoverageItem & { game: Game; workspaceGame: WorkspaceGame; creator: Creator; workspace: Pick<Workspace, 'language'> };

const INCLUDE = { game: true, workspaceGame: true, creator: true, workspace: { select: { language: true } } } as const;

export interface CoverageMatch {
  source: CoverageMatchSource;
  keyword: string | null;
  needsModeration: boolean;
}

/** The block rule covering this source in the workspace, if any. */
export function findBlockRule(db: Db, workspaceId: string, platform: string, channelId: string): Promise<BlockRule | null> {
  return db.blockRule.findFirst({ where: { workspaceId, platform, channelId } });
}

export interface StreamCoverageInput {
  gameId: string;
  tracker: Pick<Tracker, 'id' | 'workspaceId' | 'policy'>;
  sighting: { id: string; creatorId: string };
  stream: LiveStream;
  match: CoverageMatch;
}

/**
 * The coverage item of a stream for one alert tracker (one per sighting and workspace). Created on
 * the first sighting with a snapshot of the stream; on later ones only the peak viewer count moves
 * (it decides the minViewers share). A stream from a channel the workspace blocked is kept as
 * `blocked`, never queued — other workspaces' block rules don't matter.
 */
export async function recordStreamCoverage(
  db: Db,
  input: StreamCoverageInput,
  now: Date = new Date(),
  attempt = 1,
): Promise<{ id: string; isNew: boolean; status: CoverageItem['status'] }> {
  const { gameId, tracker, sighting, stream, match } = input;
  const key = { workspaceId: tracker.workspaceId, gameId, platform: stream.platform, externalId: stream.streamId };
  const existing = await db.coverageItem.findUnique({
    where: { workspaceId_gameId_platform_externalId: key },
    select: { id: true, status: true, peakViewers: true },
  });
  if (existing) {
    if (stream.viewerCount > (existing.peakViewers ?? 0)) {
      await db.coverageItem.update({ where: { id: existing.id }, data: { peakViewers: stream.viewerCount } });
    }
    return { id: existing.id, isNew: false, status: existing.status };
  }

  const rule = await findBlockRule(db, tracker.workspaceId, stream.platform, stream.channelId);
  const status = initialStatus(match.source, rule !== null, tracker.policy);
  try {
    const created = await db.coverageItem.create({
      data: {
        ...key,
        workspaceGameId: tracker.id,
        type: 'stream',
        sightingId: sighting.id,
        creatorId: sighting.creatorId,
        url: stream.channelUrl,
        title: stream.title,
        creatorName: stream.channelName,
        thumbnailUrl: stream.thumbnailUrl,
        viewers: stream.viewerCount,
        peakViewers: stream.viewerCount,
        language: stream.language,
        categoryName: stream.categoryName,
        publishedAt: stream.startedAt,
        matchSource: match.source,
        matchedKeyword: match.keyword,
        needsModeration: match.needsModeration,
        status,
        ...(status === 'blocked' && { moderatedBy: `rule:${rule!.id}`, moderatedAt: now }),
        ...(status === 'auto_approved' && { moderatedBy: 'auto', moderatedAt: now }),
        discoveredAt: now,
      },
      select: { id: true, status: true },
    });
    return { id: created.id, isNew: true, status: created.status };
  } catch (err) {
    // Old and new deploys overlap for a moment: the other one created it first.
    const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
    if (unique && attempt < 3) return recordStreamCoverage(db, input, now, attempt + 1);
    throw err;
  }
}

export async function getItem(db: Db, id: string): Promise<ItemWithGame | null> {
  return db.coverageItem.findUnique({ where: { id }, include: INCLUDE });
}

export interface ModerationResult {
  item: ItemWithGame;
  /** False when the item had already been moderated (another click, another worker). */
  changed: boolean;
  /** Block: the rule created (or found), and other pending items of that channel, now blocked too. */
  rule: BlockRule | null;
  alsoBlocked: ItemWithGame[];
}

/**
 * The one moderation entry point (Discord buttons and the dashboard). Only a pending item can be
 * moderated, exactly once: a second click or a racing worker gets `changed: false`. Block also adds
 * a block rule for the item's channel in the item's workspace and blocks that channel's other
 * pending items there. Callers check the item belongs to the actor's workspace first.
 */
export async function moderate(
  db: Db,
  itemId: string,
  action: ModerationAction,
  actor: Actor,
  now: Date = new Date(),
): Promise<ModerationResult | null> {
  const item = await getItem(db, itemId);
  if (!item) return null;
  const by = actorLabel(actor);
  const { count } = await db.coverageItem.updateMany({
    where: { id: itemId, status: 'pending' },
    data: { status: ACTION_STATUS[action], moderatedBy: by, moderatedAt: now },
  });
  if (count === 0) return { item, changed: false, rule: null, alsoBlocked: [] };

  // An approved YouTube video puts its channel on the feed watchlist (new uploads, no quota).
  if (item.platform === 'youtube' && (action === 'share' || action === 'silent')) {
    await db.creator.update({ where: { id: item.creatorId }, data: { rssWatched: true } });
  }

  let rule: BlockRule | null = null;
  let alsoBlocked: ItemWithGame[] = [];
  if (action === 'block') {
    const key = { workspaceId: item.workspaceId, platform: item.platform, channelId: item.creator.platformId };
    rule =
      (await db.blockRule.findFirst({ where: key })) ??
      (await db.blockRule.create({ data: { ...key, createdBy: by, reason: `blocked from coverage item ${item.id}` } }));
    alsoBlocked = await db.coverageItem.findMany({
      where: { workspaceId: item.workspaceId, creatorId: item.creatorId, status: 'pending' },
      include: INCLUDE,
    });
    if (alsoBlocked.length > 0) {
      await db.coverageItem.updateMany({
        where: { id: { in: alsoBlocked.map((i) => i.id) }, status: 'pending' },
        data: { status: 'blocked', moderatedBy: `rule:${rule.id}`, moderatedAt: now },
      });
      alsoBlocked = alsoBlocked.map((i) => ({ ...i, status: 'blocked', moderatedBy: `rule:${rule!.id}`, moderatedAt: now }));
    }
  }
  return { item: (await getItem(db, itemId))!, changed: true, rule, alsoBlocked };
}

/** Pending items of alert trackers not yet posted to the tracker's moderation channel, discovered since `since`. */
export function listToModerate(db: Db, since: Date): Promise<ItemWithGame[]> {
  return db.coverageItem.findMany({
    where: {
      status: 'pending',
      moderationMessageId: null,
      discoveredAt: { gte: since },
      workspaceGame: { mode: 'alert', moderationChannelId: { not: null }, isActive: true },
    },
    include: INCLUDE,
    orderBy: { discoveredAt: 'asc' },
  });
}

/**
 * Approved items not shared yet: everything a moderator chose to share, and auto-approved items
 * discovered since `since` (whether they clear minViewers is decided by the caller).
 */
export function listToShare(db: Db, since: Date): Promise<ItemWithGame[]> {
  return db.coverageItem.findMany({
    where: {
      sharedAt: null,
      workspaceGame: { mode: 'alert', isActive: true },
      OR: [{ status: 'approved_shared' }, { status: 'auto_approved', discoveredAt: { gte: since } }],
    },
    include: INCLUDE,
    orderBy: { discoveredAt: 'asc' },
  });
}

/** Takes the item for posting; false if another worker holds a fresh claim. */
export async function claimItem(db: Db, id: string, now: Date, leaseMs: number): Promise<boolean> {
  const { count } = await db.coverageItem.updateMany({
    where: { id, OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - leaseMs) } }] },
    data: { claimedAt: now },
  });
  return count === 1;
}

export async function releaseItem(db: Db, id: string): Promise<void> {
  await db.coverageItem.update({ where: { id }, data: { claimedAt: null } });
}

export async function markModerationPosted(db: Db, id: string, channelId: string, messageId: string): Promise<void> {
  await db.coverageItem.update({
    where: { id },
    data: { moderationChannelId: channelId, moderationMessageId: messageId, claimedAt: null },
  });
}

export async function markShared(db: Db, id: string, channelId: string, messageId: string, at: Date): Promise<void> {
  await db.coverageItem.update({
    where: { id },
    data: { shareChannelId: channelId, shareMessageId: messageId, sharedAt: at, claimedAt: null },
  });
}

export interface BlockRuleListing extends BlockRule {
  channelName: string | null;
}

export async function listBlockRules(db: Db, workspaceId: string): Promise<BlockRuleListing[]> {
  const rules = await db.blockRule.findMany({ where: { workspaceId }, orderBy: { createdAt: 'asc' } });
  const creators = await db.creator.findMany({
    where: { OR: rules.flatMap((r) => (r.platform && r.channelId ? [{ platform: r.platform, platformId: r.channelId }] : [])) },
    select: { platform: true, platformId: true, displayName: true },
  });
  const name = (r: BlockRule) => creators.find((c) => c.platform === r.platform && c.platformId === r.channelId)?.displayName ?? null;
  return rules.map((r) => ({ ...r, channelName: name(r) }));
}

/** Removes a block rule of the workspace (a rule of another workspace is never touched). */
export async function removeBlockRule(db: Db, workspaceId: string, id: string): Promise<BlockRule | null> {
  const rule = await db.blockRule.findFirst({ where: { id, workspaceId } });
  if (rule) await db.blockRule.delete({ where: { id } });
  return rule;
}
