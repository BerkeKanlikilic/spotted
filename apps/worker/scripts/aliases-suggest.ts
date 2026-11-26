// Suggests aliases from history: phrases that recur in category streams the matcher misses.
// Writes a CSV for review — delete rows you don't want, then `pnpm aliases:import <file>`.
//   pnpm aliases:suggest [--days 30] [--out alias-suggestions.csv]
// Nothing is changed in the database.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { toCsv } from '@spotted/core/lib/csv';
import { errorMessage } from '@spotted/core/lib/errors';
import { unionRules } from '@spotted/core/types';
import { ALIAS_COLUMNS, aliasRow, suggestAliases } from '../src/admin/aliases.js';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';

const { values } = parseArgs({
  options: { days: { type: 'string', default: '30' }, out: { type: 'string', default: 'alias-suggestions.csv' } },
});
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  const days = Number(values.days);
  if (!(days > 0)) throw new Error('--days must be a positive number');
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const [games, sightings] = await Promise.all([
    db.game.findMany({
      where: { trackers: { some: { isActive: true } } },
      select: { id: true, name: true, steamAppId: true, trackers: { select: { keywords: true, aliases: true, rejectWords: true } } },
    }),
    db.sighting.findMany({
      where: { matchSource: 'category', firstSeenAt: { gte: since } },
      select: { gameId: true, creatorId: true, title: true, titles: true },
    }),
  ]);
  const suggestions = suggestAliases(
    games.map(({ trackers, ...g }) => ({ ...g, ...unionRules(trackers) })), // every workspace's rules count as known
    sightings.map((s) => ({ gameId: s.gameId, creatorId: s.creatorId, titles: s.titles.length > 0 ? s.titles : [s.title] })),
  );
  const out = path.resolve(projectRoot, values.out);
  writeFileSync(out, toCsv(ALIAS_COLUMNS, suggestions.map(aliasRow)));
  for (const s of suggestions) {
    console.log(`${s.game}: "${s.value}" — ${s.creators} creators, ${s.streams} streams, ${s.falsePositives} false positives (${s.source})`);
  }
  console.log(`\n${suggestions.length} suggestions from ${sightings.length} category streams → ${path.relative(projectRoot, out)}`);
  console.log(`Delete the rows you don't want (kind can be alias or reject), then: pnpm aliases:import ${path.relative(projectRoot, out)}`);
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
