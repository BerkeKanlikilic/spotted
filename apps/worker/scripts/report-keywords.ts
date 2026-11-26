// Which keywords and aliases produce coverage per workspace, to spot a second game hidden in an alias.
//   pnpm report:keywords [--days 30]
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { loadDatabaseUrl } from '../src/config/env.js';
import { listKeywordUse, renderKeywordUse } from '../src/report/keywords.js';

const { values } = parseArgs({ options: { days: { type: 'string', default: '30' } } });
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  const days = Number(values.days);
  if (!(days > 0)) throw new Error('--days must be a positive number');
  console.log(renderKeywordUse(await listKeywordUse(db, days, new Date()), days));
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
