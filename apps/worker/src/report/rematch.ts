import type { Db } from '@spotted/db';
import { anyMatcher, isGenericKeyword, normalize } from '@spotted/core/matcher';
import { unionRules, type MatchingRules } from '@spotted/core/types';
import { MIN_SAMPLE, recall, type Recall } from './accuracy.js';

export interface RematchGameInput {
  id: string;
  name: string;
  mode: 'alert' | 'observe';
  /** Every workspace's rules for the game: a title counts when one of them matches (like the poller). */
  trackers: MatchingRules[];
}

/** One category sighting (ground truth): every title stored for it and what the worker recorded. */
export interface RematchSighting {
  gameId: string;
  titles: string[];
  titleMatches: boolean;
}

export interface GameRematch {
  name: string;
  mode: 'alert' | 'observe';
  before: Recall; // as recorded by the worker at the time
  after: Recall; // the current matcher over the stored titles
  gained: number;
  lost: number;
  /** Recorded as matched on a title that was never stored (before titles were kept): kept as a match. */
  unstored: number;
  /** All name keywords are single common words — recall is inflated by unrelated titles. */
  generic: boolean;
  aliases: string[];
  rejectWords: string[];
}

export interface RematchReport {
  since: Date;
  until: Date;
  days: number;
  before: Recall;
  after: Recall;
  gained: number;
  lost: number;
  unstored: number;
  games: GameRematch[];
}

/**
 * Re-runs the current matcher (normalizer, keywords, aliases, reject words) over the stored titles
 * of category sightings and compares with what was recorded. A sighting recorded as matched whose
 * stored titles no longer explain it matched on a later, unstored title — it is counted as matched
 * (the name keywords that caught it are still there), unless a reject word now vetoes a stored title.
 */
export function rematch(
  games: readonly RematchGameInput[],
  sightings: readonly RematchSighting[],
  window: { since: Date; until: Date; days: number },
): RematchReport {
  const perGame = new Map(
    games.map((g) => [
      g.id,
      {
        game: g,
        matches: anyMatcher(g.trackers),
        withoutRejects: anyMatcher(g.trackers.map((t) => ({ ...t, rejectWords: [] }))),
        rows: [] as { before: boolean; after: boolean; unstored: boolean }[],
      },
    ]),
  );

  for (const s of sightings) {
    const entry = perGame.get(s.gameId);
    if (!entry) continue;
    const titles = s.titles.map(normalize);
    const hit = titles.some((t) => entry.matches(t) !== null);
    const explained = titles.some((t) => entry.withoutRejects(t) !== null);
    const unstored = s.titleMatches && !explained;
    entry.rows.push({ before: s.titleMatches, after: hit || unstored, unstored });
  }

  const count = (rows: { before: boolean; after: boolean; unstored: boolean }[]) => ({
    before: rows.filter((r) => r.before).length,
    after: rows.filter((r) => r.after).length,
    gained: rows.filter((r) => r.after && !r.before).length,
    lost: rows.filter((r) => r.before && !r.after).length,
    unstored: rows.filter((r) => r.unstored).length,
  });

  const gameRows: GameRematch[] = [...perGame.values()]
    .filter((e) => e.rows.length > 0)
    .map(({ game, rows }) => {
      const c = count(rows);
      const rules = unionRules(game.trackers);
      return {
        name: game.name,
        mode: game.mode,
        before: recall(c.before, rows.length),
        after: recall(c.after, rows.length),
        gained: c.gained,
        lost: c.lost,
        unstored: c.unstored,
        generic: rules.keywords.length > 0 && rules.keywords.every(isGenericKeyword),
        aliases: rules.aliases,
        rejectWords: rules.rejectWords,
      };
    })
    .sort((a, b) => b.after.total - a.after.total || a.name.localeCompare(b.name));

  const all = count([...perGame.values()].flatMap((e) => e.rows));
  const total = gameRows.reduce((n, g) => n + g.after.total, 0);
  return {
    ...window,
    before: recall(all.before, total),
    after: recall(all.after, total),
    gained: all.gained,
    lost: all.lost,
    unstored: all.unstored,
    games: gameRows,
  };
}

/** Category sightings first seen in [now − days, now] with their stored titles. */
export async function computeRematch(db: Db, days: number, now: Date = new Date()): Promise<RematchReport> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const [games, sightings] = await Promise.all([
    db.game.findMany({
      select: { id: true, name: true, trackers: { select: { mode: true, keywords: true, aliases: true, rejectWords: true } } },
    }),
    db.sighting.findMany({
      where: { matchSource: 'category', firstSeenAt: { gte: since, lte: now } },
      select: { gameId: true, title: true, titles: true, titleMatches: true },
    }),
  ]);
  return rematch(
    games.map((g) => ({ id: g.id, name: g.name, mode: g.trackers.some((t) => t.mode === 'alert') ? 'alert' : 'observe', trackers: g.trackers })),
    sightings.map((s) => ({ gameId: s.gameId, titles: s.titles.length > 0 ? s.titles : [s.title], titleMatches: s.titleMatches })),
    { since, until: now, days },
  );
}

const pct = (r: Recall) => (r.rate === null ? 'n/a' : `${Math.round(r.rate * 100)}%`);
const ci = (r: Recall) => (r.ci95 ? `${Math.round(r.ci95[0] * 100)}–${Math.round(r.ci95[1] * 100)}%` : 'n/a');
const cell = (s: string) => s.replaceAll('|', '\\|');
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export function renderRematchMarkdown(report: RematchReport): string {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const delta = report.after.caught - report.before.caught;
  return [
    `# Rematch — ${day(report.until)}`,
    '',
    `**Title-match recall: ${pct(report.before)} recorded → ${pct(report.after)} with the current matcher (${signed(delta)} of ${report.after.total} category streams).**`,
    '',
    `Window: last ${report.days} days (${day(report.since)} → ${day(report.until)}), category streams only (ground truth).`,
    `*Recorded* = what the worker flagged at the time. *Now* = today's normalizer, keywords, aliases and reject words re-run over the stored titles.`,
    '',
    '| Scope | Recorded | Now | 95% CI (now) | Gained | Lost |',
    '|---|---|---|---|---|---|',
    `| **All games** | **${pct(report.before)}** | **${pct(report.after)}** | ${ci(report.after)} | ${report.gained} | ${report.lost} |`,
    '',
    '## Per game',
    '',
    `Sorted by category streams; under ${MIN_SAMPLE} is a small sample. *generic* = the name is a common word, so its recall is inflated by unrelated titles.`,
    '',
    '| Game | Streams | Recorded | Now | Δ | Gained | Lost | Aliases | Reject words |',
    '|---|---|---|---|---|---|---|---|---|',
    ...report.games.map((g) => {
      const notes = [g.after.total < MIN_SAMPLE ? 'small sample' : '', g.generic ? 'generic' : ''].filter(Boolean);
      return `| ${cell(g.name)}${notes.length ? ` *(${notes.join(', ')})*` : ''} | ${g.after.total} | ${g.after.total < MIN_SAMPLE ? '—' : pct(g.before)} | ${g.after.total < MIN_SAMPLE ? '—' : pct(g.after)} | ${signed(g.after.caught - g.before.caught)} | ${g.gained} | ${g.lost} | ${cell(g.aliases.join('; ')) || '—'} | ${cell(g.rejectWords.join('; ')) || '—'} |`;
    }),
    '',
    '## Notes',
    '',
    `- ${report.unstored} streams were recorded as matched on a title that was not stored (only the first title was kept before round 3). They stay counted as matched.`,
    '- Recall can only rise from new normalizer rules and aliases; it falls only where a reject word vetoes a title.',
    '',
  ].join('\n');
}
