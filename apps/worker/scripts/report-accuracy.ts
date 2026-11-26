// Title-match accuracy report.  Usage: pnpm report:accuracy [--days 7] [--rematch]
// Prints the report and writes reports/accuracy-YYYY-MM-DD.md.
// --rematch re-runs the current matcher (normalizer, keywords, aliases, reject words) over the
// stored titles and compares with what was recorded → reports/rematch-YYYY-MM-DD.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { loadDatabaseUrl } from '../src/config/env.js';
import { projectRoot } from '../src/config/load-env.js';
import { computeAccuracy, renderAccuracyMarkdown } from '../src/report/accuracy.js';
import { computeRematch, renderRematchMarkdown } from '../src/report/rematch.js';

const { values } = parseArgs({
  options: { days: { type: 'string', default: '7' }, rematch: { type: 'boolean', default: false } },
});
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  const days = Number(values.days);
  if (!(days > 0)) throw new Error('--days must be a positive number');
  const now = new Date();
  const [name, markdown] = values.rematch
    ? ['rematch', renderRematchMarkdown(await computeRematch(db, days, now))]
    : ['accuracy', renderAccuracyMarkdown(await computeAccuracy(db, days, now))];
  const dir = path.join(projectRoot, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${now.toISOString().slice(0, 10)}.md`);
  writeFileSync(file, markdown);
  console.log(markdown);
  console.log(`Written to ${path.relative(projectRoot, file)}`);
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
