import type { Db } from '@spotted/db';
import type { Platform } from '@spotted/core/types';

/** Per-game recall below this many category sightings is flagged as a small sample. */
export const MIN_SAMPLE = 20;

export interface Recall {
  caught: number; // category sightings whose title matched
  total: number; // category sightings
  rate: number | null; // caught / total; null when total = 0
  ci95: [number, number] | null; // Wilson score interval
}

export interface GameAccuracy {
  name: string;
  mode: 'alert' | 'observe';
  hasCategory: boolean;
  categorySightings: number;
  titleSightings: number;
  recall: Recall;
}

export interface AccuracyReport {
  since: Date;
  until: Date;
  days: number;
  recall: Recall;
  recallByPlatform: Partial<Record<Platform, Recall>>;
  /** Median of per-game recall over games with at least MIN_SAMPLE category sightings. */
  medianGameRecall: number | null;
  gamesInMedian: number;
  platforms: { platform: Platform; sightings: number; creators: number }[];
  languages: { language: string; sightings: number }[];
  /** Title-match recall of category streams in the 10 busiest languages. */
  recallByLanguage: { language: string; recall: Recall }[];
  games: GameAccuracy[];
  /** Games with no own category on any platform — title matching is their only source. */
  titleOnlyGames: { name: string; titleSightings: number }[];
}

export function recall(caught: number, total: number): Recall {
  if (total === 0) return { caught, total, rate: null, ci95: null };
  const z = 1.96;
  const p = caught / total;
  const denom = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denom;
  return { caught, total, rate: p, ci95: [Math.max(0, centre - half), Math.min(1, centre + half)] };
}

/** Sightings first seen in [now − days, now], aggregated in memory (thousands of rows, not millions). */
export async function computeAccuracy(db: Db, days: number, now: Date = new Date()): Promise<AccuracyReport> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const [rows, games] = await Promise.all([
    db.sighting.findMany({
      where: { firstSeenAt: { gte: since, lte: now } },
      select: { gameId: true, platform: true, creatorId: true, language: true, matchSource: true, titleMatches: true },
    }),
    db.game.findMany({
      select: { id: true, name: true, twitchCategoryId: true, kickCategoryId: true, trackers: { select: { mode: true, isActive: true } } },
    }),
  ]);

  const category = rows.filter((r) => r.matchSource === 'category');
  const caught = (list: typeof rows) => list.filter((r) => r.titleMatches).length;

  const recallByPlatform: AccuracyReport['recallByPlatform'] = {};
  const platformNames = [...new Set(rows.map((r) => r.platform as Platform))].sort();
  for (const platform of platformNames) {
    const list = category.filter((r) => r.platform === platform);
    if (list.length > 0) recallByPlatform[platform] = recall(caught(list), list.length);
  }

  const perGame: GameAccuracy[] = games
    .map((g) => {
      const mine = rows.filter((r) => r.gameId === g.id);
      const cat = mine.filter((r) => r.matchSource === 'category');
      return {
        name: g.name,
        mode: g.trackers.some((t) => t.mode === 'alert') ? ('alert' as const) : ('observe' as const),
        hasCategory: Boolean(g.twitchCategoryId || g.kickCategoryId),
        categorySightings: cat.length,
        titleSightings: mine.length - cat.length,
        recall: recall(caught(cat), cat.length),
        active: g.trackers.some((t) => t.isActive),
      };
    })
    .filter((g) => g.active || g.categorySightings + g.titleSightings > 0)
    .map(({ active: _active, ...g }) => g)
    .sort((a, b) => b.categorySightings + b.titleSightings - (a.categorySightings + a.titleSightings) || a.name.localeCompare(b.name));

  const sampled = perGame.filter((g) => g.recall.total >= MIN_SAMPLE).map((g) => g.recall.rate!);
  const languages = new Map<string, number>();
  for (const r of rows) languages.set(r.language ?? 'unknown', (languages.get(r.language ?? 'unknown') ?? 0) + 1);

  const byLanguage = new Map<string, typeof category>();
  for (const r of category) {
    const language = r.language ?? 'unknown';
    byLanguage.set(language, [...(byLanguage.get(language) ?? []), r]);
  }

  return {
    since,
    until: now,
    days,
    recall: recall(caught(category), category.length),
    recallByPlatform,
    medianGameRecall: median(sampled),
    gamesInMedian: sampled.length,
    platforms: platformNames.map((platform) => {
      const list = rows.filter((r) => r.platform === platform);
      return { platform, sightings: list.length, creators: new Set(list.map((r) => r.creatorId)).size };
    }),
    languages: [...languages.entries()]
      .map(([language, sightings]) => ({ language, sightings }))
      .sort((a, b) => b.sightings - a.sightings || a.language.localeCompare(b.language))
      .slice(0, 10),
    recallByLanguage: [...byLanguage.entries()]
      .map(([language, list]) => ({ language, recall: recall(caught(list), list.length) }))
      .sort((a, b) => b.recall.total - a.recall.total || a.language.localeCompare(b.language))
      .slice(0, 10),
    games: perGame,
    titleOnlyGames: perGame.filter((g) => !g.hasCategory).map((g) => ({ name: g.name, titleSightings: g.titleSightings })),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const pct = (rate: number | null) => (rate === null ? 'n/a' : `${Math.round(rate * 100)}%`);
const ci = (r: Recall) => (r.ci95 ? `${pct(r.ci95[0])}–${pct(r.ci95[1])}` : 'n/a');
const cell = (s: string) => s.replaceAll('|', '\\|');

/** The one-line answer, also used by the Discord heartbeat. */
export function headline(report: Pick<AccuracyReport, 'recall'>): string {
  const r = report.recall;
  return r.rate === null
    ? 'No streams in games’ own categories yet, so title-match recall is unknown.'
    : `Title matching would have caught ${pct(r.rate)} of streams for games that have a category (${r.caught} of ${r.total}).`;
}

export function renderAccuracyMarkdown(report: AccuracyReport): string {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const lines: string[] = [
    `# Accuracy report — ${day(report.until)}`,
    '',
    `**${headline(report)}**`,
    '',
    `Window: last ${report.days} days (${day(report.since)} → ${report.until.toISOString().slice(0, 16).replace('T', ' ')} UTC), by first-seen time.`,
    '',
    '## Title-match recall',
    '',
    'Among streams in a game’s own Twitch/Kick category (ground truth), the share whose title matches the game’s keywords — i.e. what title matching alone would find for a game without a category.',
    '',
    '| Scope | Recall | 95% CI | Caught / streams |',
    '|---|---|---|---|',
    `| **All platforms** | **${pct(report.recall.rate)}** | ${ci(report.recall)} | ${report.recall.caught} / ${report.recall.total} |`,
    ...Object.entries(report.recallByPlatform).map(
      ([platform, r]) => `| ${platform} | ${pct(r.rate)} | ${ci(r)} | ${r.caught} / ${r.total} |`,
    ),
    '',
    report.medianGameRecall === null
      ? `No game has ${MIN_SAMPLE}+ category streams yet, so there is no per-game median.`
      : `Median per-game recall: **${pct(report.medianGameRecall)}** over ${report.gamesInMedian} games with ${MIN_SAMPLE}+ category streams (the pooled number above is weighted towards busy games).`,
    '',
    '### By language',
    '',
    'The 10 languages with the most category streams.',
    '',
    '| Language | Recall | 95% CI | Caught / streams |',
    '|---|---|---|---|',
    ...report.recallByLanguage.map((l) => `| ${cell(l.language)} | ${l.recall.total < MIN_SAMPLE ? '—' : pct(l.recall.rate)} | ${l.recall.total < MIN_SAMPLE ? '—' : ci(l.recall)} | ${l.recall.caught} / ${l.recall.total} |`),
    '',
    '### Per game',
    '',
    `Recall is only shown from ${MIN_SAMPLE} category streams up; below that it says little.`,
    '',
    '| Game | Mode | Category streams | Recall | Title-only sightings |',
    '|---|---|---|---|---|',
    ...report.games
      .filter((g) => g.hasCategory)
      .map(
        (g) =>
          `| ${cell(g.name)} | ${g.mode} | ${g.categorySightings} | ${g.recall.total < MIN_SAMPLE ? '—' : pct(g.recall.rate)} | ${g.titleSightings} |`,
      ),
    '',
    '## Games without a category (title matching only)',
    '',
    report.titleOnlyGames.length === 0
      ? 'None — every tracked game has its own category on at least one platform.'
      : `${report.titleOnlyGames.filter((g) => g.titleSightings > 0).length} of ${report.titleOnlyGames.length} were found at all by title matching.`,
    '',
    ...(report.titleOnlyGames.length > 0
      ? [
          '| Game | Title-match sightings |',
          '|---|---|',
          ...report.titleOnlyGames.map((g) => `| ${cell(g.name)} | ${g.titleSightings} |`),
          '',
        ]
      : []),
    '## Volume',
    '',
    '| Platform | Sightings | Unique creators |',
    '|---|---|---|',
    ...report.platforms.map((p) => `| ${p.platform} | ${p.sightings} | ${p.creators} |`),
    '',
    `Top languages: ${report.languages.map((l) => `${l.language} ${l.sightings}`).join(', ') || 'none'}.`,
    '',
    '## Notes',
    '',
    '- A sighting is one stream of one game; a stream counts once however long it runs.',
    '- `titleMatches` is true if the title matched at any poll (titles change mid-stream).',
    '- Generic names (e.g. “PEAK”) match common words, which inflates their recall; check per-game rows.',
    '',
  ];
  return lines.join('\n');
}
