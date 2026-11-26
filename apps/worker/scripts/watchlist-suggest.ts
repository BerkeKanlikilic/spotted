// Suggests "answer-key" games: Twitch categories past the biggest ones that are recent indie
// games on Steam. Writes a CSV for review — delete rows you don't want, then run
// `pnpm watchlist:import <file>`. Nothing is inserted here.
//   pnpm watchlist:suggest [--skip 300] [--pages 3] [--months 24] [--out watchlist-suggestions.csv]
// Steam answers are cached in the DB, so a rerun (e.g. after a Steam 429) resumes quickly.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { toCsv } from '@spotted/core/lib/csv';
import { errorMessage } from '@spotted/core/lib/errors';
import { SUGGESTION_COLUMNS, suggestionRow, suggestWatchlist } from '../src/admin/watchlist.js';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';
import { createTwitchTopGames } from '../src/providers/twitch.js';
import { createSteamCache } from '@spotted/core/storage/steam-cache';
import { SteamStore } from '@spotted/core/steam/store';

const { values } = parseArgs({
  options: {
    skip: { type: 'string', default: '300' },
    pages: { type: 'string', default: '3' },
    months: { type: 'string', default: '24' },
    out: { type: 'string', default: 'watchlist-suggestions.csv' },
  },
});
const int = (name: string, value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a whole number`);
  return n;
};

const clientId = process.env.TWITCH_CLIENT_ID?.trim();
const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  if (!clientId || !clientSecret) throw new Error('TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET are required (.env)');
  const steam = new SteamStore({ cache: createSteamCache(db) });
  const tracked = new Set(
    (await db.game.findMany({ select: { steamAppId: true } })).flatMap((g) => (g.steamAppId ? [g.steamAppId] : [])),
  );
  const started = Date.now();
  const result = await suggestWatchlist({
    twitch: createTwitchTopGames(clientId, clientSecret),
    steam,
    skip: int('skip', values.skip),
    pages: int('pages', values.pages),
    months: int('months', values.months),
    tracked,
    now: new Date(),
    onProgress: (done, total) => {
      if (done % 25 === 0 || done === total) {
        console.log(`  ${done}/${total} categories checked (${steam.requests} Steam requests, ${Math.round((Date.now() - started) / 1000)}s)`);
      }
    },
  });

  const out = path.resolve(projectRoot, values.out);
  writeFileSync(out, toCsv(SUGGESTION_COLUMNS, result.suggestions.map(suggestionRow)));
  console.log(`\nExamined ${result.examined} Twitch categories (ranks ${Number(values.skip) + 1}+).`);
  console.log(`Rejected: ${Object.entries(result.rejected).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(`Suggested ${result.suggestions.length} games → ${path.relative(projectRoot, out)}`);
  console.log('Delete the rows you don\'t want, then: pnpm watchlist:import ' + path.relative(projectRoot, out));
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
