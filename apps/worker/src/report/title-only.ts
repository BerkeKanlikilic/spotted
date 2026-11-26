import type { Db } from '@spotted/db';

/** A sighting found only by its title (outside the game's own category) — to hand-check. */
export interface TitleOnlyRow {
  firstSeenAt: Date;
  game: string;
  platform: string;
  matchedVia: 'title' | 'alias';
  channel: string;
  url: string;
  peakViewers: number;
  language: string | null;
  category: string | null;
  titles: string[];
}

export const TITLE_ONLY_COLUMNS = [
  'firstSeen',
  'game',
  'platform',
  'matchedVia',
  'channel',
  'url',
  'peakViewers',
  'language',
  'category',
  'titles',
  'verdict', // left blank: a reviewer fills in real / false
] as const;

export async function listTitleOnly(db: Db, days: number, now: Date = new Date()): Promise<TitleOnlyRow[]> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const rows = await db.sighting.findMany({
    where: { matchSource: { in: ['title', 'alias'] }, firstSeenAt: { gte: since, lte: now } },
    include: { creator: { select: { displayName: true, url: true } }, game: { select: { name: true } } },
    orderBy: [{ game: { name: 'asc' } }, { firstSeenAt: 'asc' }],
  });
  return rows.map((r) => ({
    firstSeenAt: r.firstSeenAt,
    game: r.game.name,
    platform: r.platform,
    matchedVia: r.matchSource === 'alias' ? 'alias' : 'title',
    channel: r.creator.displayName,
    url: r.creator.url,
    peakViewers: r.peakViewers,
    language: r.language,
    category: r.categoryName,
    titles: r.titles.length > 0 ? r.titles : [r.title],
  }));
}

export function titleOnlyCsvRow(r: TitleOnlyRow): string[] {
  return [
    r.firstSeenAt.toISOString().slice(0, 16).replace('T', ' '),
    r.game,
    r.platform,
    r.matchedVia,
    r.channel,
    r.url,
    String(r.peakViewers),
    r.language ?? '',
    r.category ?? '',
    r.titles.join(' ⏵ '),
    '',
  ];
}

const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\s+/g, ' ');

export function renderTitleOnlyMarkdown(rows: readonly TitleOnlyRow[], days: number): string {
  const byGame = new Map<string, number>();
  for (const r of rows) byGame.set(r.game, (byGame.get(r.game) ?? 0) + 1);
  return [
    `# Title-only sightings — last ${days} days`,
    '',
    `${rows.length} streams found only by title (outside the game's own category), ${byGame.size} games. ` +
      'Check each: is it really the game? False ones are reject-word candidates (`pnpm game reject add`).',
    '',
    '| First seen (UTC) | Game | Via | Channel | Viewers | Category | Title(s) |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.firstSeenAt.toISOString().slice(0, 16).replace('T', ' ')} | ${cell(r.game)} | ${r.platform} ${r.matchedVia} | [${cell(r.channel)}](${r.url}) | ${r.peakViewers} | ${cell(r.category ?? '—')} | ${cell(r.titles.join(' ⏵ '))} |`,
    ),
    '',
  ].join('\n');
}
