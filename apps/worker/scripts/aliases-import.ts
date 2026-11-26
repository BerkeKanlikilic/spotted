// Adds the rows of a reviewed aliases CSV (from `aliases:suggest`, or the committed aliases.csv)
// as aliases / reject words, matched to tracked games by steamAppId. A game several workspaces
// track needs --workspace (aliases are per workspace).
//   pnpm aliases:import aliases.csv [--workspace <id>]
// Entries a game already has are skipped, so importing the same file twice is harmless.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { parseCsv } from '@spotted/core/lib/csv';
import { errorMessage } from '@spotted/core/lib/errors';
import { editWordList, findTracker } from '@spotted/core/storage/games';
import { parseAliasRows } from '../src/admin/aliases.js';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { workspace: { type: 'string' } } });
const file = positionals[0];
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  if (!file) throw new Error('Usage: pnpm aliases:import <file.csv>');
  const { rows, errors } = parseAliasRows(parseCsv(readFileSync(path.resolve(projectRoot, file), 'utf8')));
  for (const error of errors) console.error(`Skipped ${error}`);

  let added = 0;
  let unchanged = 0;
  let unknown = 0;
  for (const row of rows) {
    const tracker = await findTracker(db, String(row.steamAppId), values.workspace);
    if (!tracker) {
      console.error(`Skipped line ${row.line}: no tracked game with Steam app ${row.steamAppId}`);
      unknown++;
      continue;
    }
    const { changed } = await editWordList(db, tracker.id, row.kind === 'alias' ? 'aliases' : 'rejectWords', 'add', row.value);
    if (changed) {
      console.log(`${tracker.game.name} (${tracker.workspaceId}): + ${row.kind} "${row.value}"`);
      added++;
    } else unchanged++;
  }
  console.log(`Added ${added} (${unchanged} already there, ${unknown} unknown games, ${errors.length} invalid rows).`);
  console.log('The worker picks them up on its next cycle.');
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
