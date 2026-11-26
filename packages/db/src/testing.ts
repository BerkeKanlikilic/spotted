import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { createDb, type Db } from './index.js';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../prisma/migrations');

/**
 * Real Postgres for tests without Docker: PGlite (Postgres compiled to WASM, in-process) with all
 * migrations applied, reached through the production `pg` driver adapter over a local socket.
 * One database per test file; every table is emptied before each test.
 * Caveat: PGlite's socket server drops the connection after any SQL error (real Postgres
 * doesn't), so tests must not provoke real constraint errors — simulate them instead.
 */
export function useTestDb(): { readonly db: Db } {
  const ctx = {} as { db: Db };
  let pglite: PGlite;
  let server: PGLiteSocketServer;

  beforeAll(async () => {
    pglite = await PGlite.create();
    const migrations = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const name of migrations) {
      await pglite.exec(readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
    }
    server = new PGLiteSocketServer({ db: pglite, host: '127.0.0.1', port: 0 });
    await server.start();
    // PGlite is single-connection: one pooled connection keeps the socket server happy.
    ctx.db = createDb(`postgresql://postgres:postgres@${server.getServerConn()}/postgres`, { maxConnections: 1 });
  }, 60_000);

  beforeEach(async () => {
    const tables = await ctx.db.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const names = tables.map((t) => `"${t.tablename}"`).join(', ');
    if (names) await ctx.db.$executeRawUnsafe(`TRUNCATE ${names} CASCADE`);
    // The rows the migrations seed: the free plan, the default workspace and the research workspace.
    await ctx.db.plan.create({ data: { id: 'free', name: 'Free', maxGames: 1, youtubeSearchIntervalHours: 24, sources: ['twitch', 'kick', 'youtube'] } });
    await ctx.db.workspace.create({ data: { id: 'default', name: 'Default', planId: 'free' } });
    await ctx.db.workspace.create({ data: { id: 'research', name: 'Research', kind: 'research', planId: 'free' } });
  });

  afterAll(async () => {
    await ctx.db?.$disconnect();
    await server?.stop();
    await pglite?.close();
  });

  return ctx;
}
