// What the dashboard reads: the coverage feed, stats and the CSV export. Every function takes the
// workspace id, and web code reaches them only through `workspaceScope`. Onboarding's sample items
// (`isTest`) never show up here.
import { Prisma, type CoverageItem, type Db } from '@spotted/db';
import { APPROVED, type CoverageStatus, type CoverageType } from '../coverage.js';
import { toCsv } from '../lib/csv.js';

export interface CoverageFilter {
  /** One tracker of the workspace; all of them when left out. */
  trackerId?: string;
  platform?: string;
  type?: CoverageType;
  status?: CoverageStatus;
  /** Inclusive, on the item's stream start / upload time. */
  from?: Date;
  to?: Date;
}

export type FeedItem = Pick<
  CoverageItem,
  | 'id'
  | 'platform'
  | 'type'
  | 'url'
  | 'title'
  | 'creatorName'
  | 'thumbnailUrl'
  | 'viewers'
  | 'peakViewers'
  | 'language'
  | 'categoryName'
  | 'publishedAt'
  | 'matchSource'
  | 'matchedKeyword'
  | 'needsModeration'
  | 'status'
  | 'moderatedBy'
  | 'moderatedAt'
  | 'sharedAt'
  | 'apiDataRemovedAt'
>;

const FEED_SELECT = {
  id: true,
  platform: true,
  type: true,
  url: true,
  title: true,
  creatorName: true,
  thumbnailUrl: true,
  viewers: true,
  peakViewers: true,
  language: true,
  categoryName: true,
  publishedAt: true,
  matchSource: true,
  matchedKeyword: true,
  needsModeration: true,
  status: true,
  moderatedBy: true,
  moderatedAt: true,
  sharedAt: true,
  apiDataRemovedAt: true,
} as const;

function where(workspaceId: string, f: CoverageFilter): Prisma.CoverageItemWhereInput {
  return {
    workspaceId,
    isTest: false,
    ...(f.trackerId && { workspaceGameId: f.trackerId }),
    ...(f.platform && { platform: f.platform }),
    ...(f.type && { type: f.type }),
    ...(f.status && { status: f.status }),
    ...((f.from || f.to) && { publishedAt: { ...(f.from && { gte: f.from }), ...(f.to && { lte: f.to }) } }),
  };
}

export interface CoveragePage {
  items: FeedItem[];
  /** Pass as `cursor` for the next (older) page; null on the last one. */
  nextCursor: string | null;
}

/** Newest first, a page at a time. A cursor from another workspace finds nothing. */
export async function listCoverage(db: Db, workspaceId: string, filter: CoverageFilter = {}, opts: { cursor?: string; take?: number } = {}): Promise<CoveragePage> {
  const take = opts.take ?? 30;
  const rows = await db.coverageItem.findMany({
    where: where(workspaceId, filter),
    select: FEED_SELECT,
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: take + 1,
    ...(opts.cursor && { cursor: { id: opts.cursor }, skip: 1 }),
  });
  const items = rows.slice(0, take);
  return { items, nextCursor: rows.length > take ? items.at(-1)!.id : null };
}

export function countPending(db: Db, workspaceId: string): Promise<number> {
  return db.coverageItem.count({ where: { workspaceId, isTest: false, status: 'pending' } });
}

export interface CoverageStats {
  /** One row per UTC day and platform with approved items, oldest first. */
  daily: { day: string; platform: string; items: number }[];
  items: number;
  /** Twitch and Kick streams only: the highest peak of one stream, and all stream peaks added up. */
  peakViewers: number;
  totalViewers: number;
  topCreators: { name: string; platform: string; url: string; items: number; peakViewers: number | null }[];
}

/**
 * Approved coverage only. YouTube view counts stay out of the viewer totals and the creator ranking:
 * the API policy allows no metrics derived from them (docs/youtube-compliance.md).
 */
export async function coverageStats(db: Db, workspaceId: string, filter: Pick<CoverageFilter, 'trackerId' | 'from' | 'to'> = {}): Promise<CoverageStats> {
  const conditions = [
    Prisma.sql`i."workspaceId" = ${workspaceId}`,
    Prisma.sql`NOT i."isTest"`,
    Prisma.sql`i."status"::text IN (${Prisma.join(APPROVED)})`,
    ...(filter.trackerId ? [Prisma.sql`i."workspaceGameId" = ${filter.trackerId}`] : []),
    ...(filter.from ? [Prisma.sql`i."publishedAt" >= ${filter.from}`] : []),
    ...(filter.to ? [Prisma.sql`i."publishedAt" <= ${filter.to}`] : []),
  ];
  const approved = Prisma.join(conditions, ' AND ');
  const peak = Prisma.sql`CASE WHEN i."type" = 'stream' AND i."platform" <> 'youtube' THEN GREATEST(i."viewers", i."peakViewers") END`;

  const [daily, totals, top] = await Promise.all([
    db.$queryRaw<CoverageStats['daily']>`
      SELECT to_char(i."publishedAt", 'YYYY-MM-DD') AS day, i."platform" AS platform, count(*)::int AS items
      FROM "CoverageItem" i WHERE ${approved} GROUP BY 1, 2 ORDER BY 1, 2`,
    db.$queryRaw<{ items: number; peak: number | null; total: number | null }[]>`
      SELECT count(*)::int AS items, max(${peak})::int AS peak, sum(${peak})::float8 AS total
      FROM "CoverageItem" i WHERE ${approved}`,
    db.$queryRaw<CoverageStats['topCreators']>`
      SELECT c."displayName" AS name, c."platform" AS platform, c."url" AS url, count(*)::int AS items, max(${peak})::int AS "peakViewers"
      FROM "CoverageItem" i JOIN "Creator" c ON c."id" = i."creatorId"
      WHERE ${approved} GROUP BY c."id" ORDER BY items DESC, "peakViewers" DESC NULLS LAST, name LIMIT 10`,
  ]);
  const sum = totals[0]!;
  return { daily, items: sum.items, peakViewers: sum.peak ?? 0, totalViewers: sum.total ?? 0, topCreators: top };
}

/** A spreadsheet runs a cell starting with these as a formula; titles and names are other people's text. */
export const csvSafe = (cell: string) => (/^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell);

export const EXPORT_COLUMNS = ['date', 'platform', 'type', 'creator', 'url', 'title', 'viewers_or_views', 'language'] as const;

/** The approved coverage matching the filter as CSV (a status filter doesn't apply), oldest first. */
export async function exportCoverageCsv(db: Db, workspaceId: string, filter: Omit<CoverageFilter, 'status'> = {}): Promise<string> {
  const items = await db.coverageItem.findMany({
    where: { ...where(workspaceId, filter), status: { in: [...APPROVED] } },
    select: { publishedAt: true, platform: true, type: true, creatorName: true, url: true, title: true, viewers: true, peakViewers: true, language: true },
    orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }],
  });
  const rows = items.map((i) => {
    const audience = i.viewers === null && i.peakViewers === null ? '' : String(Math.max(i.viewers ?? 0, i.peakViewers ?? 0));
    return [i.publishedAt.toISOString(), i.platform, i.type, csvSafe(i.creatorName), i.url, csvSafe(i.title), audience, i.language ?? ''];
  });
  return toCsv(EXPORT_COLUMNS, rows);
}
