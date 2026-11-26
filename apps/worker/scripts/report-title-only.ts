// Title-only sightings (outside the game's own category), for hand-checking false positives.
//   pnpm report:title-only [--days 7]
// Prints a table and writes reports/title-only-YYYY-MM-DD.csv with an empty `verdict` column.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { toCsv } from '@spotted/core/lib/csv';
import { errorMessage } from '@spotted/core/lib/errors';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';
import { listTitleOnly, renderTitleOnlyMarkdown, TITLE_ONLY_COLUMNS, titleOnlyCsvRow } from '../src/report/title-only.js';

const { values } = parseArgs({ options: { days: { type: 'string', default: '7' } } });
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  const days = Number(values.days);
  if (!(days > 0)) throw new Error('--days must be a positive number');
  const now = new Date();
  const rows = await listTitleOnly(db, days, now);
  const dir = path.join(projectRoot, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `title-only-${now.toISOString().slice(0, 10)}.csv`);
  writeFileSync(file, toCsv(TITLE_ONLY_COLUMNS, rows.map(titleOnlyCsvRow)));
  console.log(renderTitleOnlyMarkdown(rows, days));
  console.log(`Written to ${path.relative(projectRoot, file)}`);
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
