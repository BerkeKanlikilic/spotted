// The database package: Prisma schema + migrations (prisma/), the generated client, and the one way
// to open it (Prisma 7 driver adapter over node-postgres). Everything else imports the client from here.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export * from './generated/prisma/client.js';

export type Db = PrismaClient;

export interface DbOptions {
  /** Max pooled connections. The worker runs one query at a time; each connection costs Postgres memory. */
  maxConnections?: number;
  /**
   * An idle pooled connection failed (e.g. Postgres restarted). Without a handler pg would crash the
   * process. Log it via `errorMessage` only: pg errors can carry the connection string.
   */
  onPoolError?: (err: Error) => void;
}

export function createDb(databaseUrl: string, options: DbOptions = {}): Db {
  const adapter = new PrismaPg(
    {
      connectionString: databaseUrl,
      max: options.maxConnections ?? 3,
      // pg defaults are no connect timeout and a 10s idle timeout; keep connections across
      // 90s cycles instead of reconnecting every time, and fail a hung connect.
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 5 * 60_000,
    },
    { onPoolError: options.onPoolError ?? (() => undefined) },
  );
  return new PrismaClient({ adapter });
}

let instance: Db | undefined;

/** The process-wide PrismaClient. */
export function getDb(databaseUrl: string, options: DbOptions = {}): Db {
  instance ??= createDb(databaseUrl, options);
  return instance;
}
