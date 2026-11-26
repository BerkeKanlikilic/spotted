import 'server-only';
import { createDb, type Db } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { webEnv } from './env';

// One client per server process; dev reloads keep it on globalThis instead of opening new pools.
const g = globalThis as unknown as { cwDb?: Db };

export function db(): Db {
  g.cwDb ??= createDb(webEnv().DATABASE_URL, {
    maxConnections: 5,
    onPoolError: (err) => console.warn(`idle database connection failed: ${errorMessage(err)}`),
  });
  return g.cwDb;
}
