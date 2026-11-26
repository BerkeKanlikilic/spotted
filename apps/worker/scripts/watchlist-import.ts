// Inserts the rows of a reviewed `watchlist:suggest` CSV (or the committed watchlist.csv) as
// games of the research workspace (or --workspace) — `observe` unless a `mode` column says otherwise.
//   pnpm watchlist:import watchlist.csv [--workspace <id>]
// Already-tracked Steam apps are skipped, so importing the same file twice is harmless.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { parseCsv } from '@spotted/core/lib/csv';
import { errorMessage } from '@spotted/core/lib/errors';
import { addGame, GameExistsError, RESEARCH_WORKSPACE_ID } from '@spotted/core/storage/games';
import { parseSuggestionRows } from '../src/admin/watchlist.js';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { workspace: { type: 'string' } } });
const file = positionals[0];
const workspaceId = values.workspace ?? RESEARCH_WORKSPACE_ID;
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  if (!file) throw new Error('Usage: pnpm watchlist:import <file.csv>');
  const { rows, errors } = parseSuggestionRows(parseCsv(readFileSync(path.resolve(projectRoot, file), 'utf8')));
  for (const error of errors) console.error(`Skipped ${error}`);

  let added = 0;
  let skipped = 0;
  for (const row of rows) {
    try {
      await addGame(db, {
        steamAppId: row.steamAppId,
        name: row.name,
        keywords: row.keywords,
        mode: row.mode,
        twitchCategoryId: row.twitchCategoryId,
      }, workspaceId);
      added++;
    } catch (err) {
      if (!(err instanceof GameExistsError)) throw err;
      skipped++;
    }
  }
  console.log(`Imported ${added} games (${skipped} already tracked, ${errors.length} invalid rows).`);
  console.log('Missing categories are looked up by the worker on its next cycle. See: pnpm game list');
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
