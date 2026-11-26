import type { Db } from '@spotted/db';
import { APPROVED, type CoverageStatus } from '@spotted/core/coverage';
import { RESEARCH_WORKSPACE_ID } from '@spotted/core/storage/games';

export interface KeywordRow {
  workspace: string;
  game: string;
  keyword: string;
  source: string;
  items: number;
  approved: number;
}

/**
 * Which keywords and aliases produce coverage, per workspace: a second game hidden in an alias
 * shows up as an alias carrying a large share of a workspace's items. Category matches are left out.
 */
export async function listKeywordUse(db: Db, days: number, now: Date): Promise<KeywordRow[]> {
  const rows = await db.coverageItem.groupBy({
    by: ['workspaceId', 'gameId', 'matchedKeyword', 'matchSource', 'status'],
    where: {
      isTest: false,
      workspaceId: { not: RESEARCH_WORKSPACE_ID },
      matchSource: { notIn: ['category', 'creator_stream'] },
      discoveredAt: { gte: new Date(now.getTime() - days * 86_400_000) },
    },
    _count: true,
  });
  const [workspaces, games] = await Promise.all([
    db.workspace.findMany({ where: { id: { in: rows.map((r) => r.workspaceId) } }, select: { id: true, name: true } }),
    db.game.findMany({ where: { id: { in: rows.map((r) => r.gameId) } }, select: { id: true, name: true } }),
  ]);
  const merged = new Map<string, KeywordRow>();
  for (const r of rows) {
    const key = [r.workspaceId, r.gameId, r.matchedKeyword, r.matchSource].join('\0');
    const row = merged.get(key) ?? {
      workspace: workspaces.find((w) => w.id === r.workspaceId)?.name ?? r.workspaceId,
      game: games.find((g) => g.id === r.gameId)?.name ?? r.gameId,
      keyword: r.matchedKeyword ?? '(none)',
      source: r.matchSource,
      items: 0,
      approved: 0,
    };
    row.items += r._count;
    if (APPROVED.includes(r.status as CoverageStatus)) row.approved += r._count;
    merged.set(key, row);
  }
  return [...merged.values()].sort((a, b) => a.workspace.localeCompare(b.workspace) || b.items - a.items);
}

export function renderKeywordUse(rows: readonly KeywordRow[], days: number): string {
  const lines = [`# Keyword use — last ${days} days`, '', `${rows.length} keywords and aliases with coverage outside a category.`, ''];
  lines.push('| Workspace | Game | Keyword | Via | Items | Approved |', '|---|---|---|---|---|---|');
  for (const r of rows) lines.push(`| ${r.workspace} | ${r.game} | ${r.keyword} | ${r.source} | ${r.items} | ${r.approved} |`);
  return lines.join('\n');
}
