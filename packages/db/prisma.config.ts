// Prisma ORM 7 CLI config (migrate, studio, generate). Prisma 7 no longer reads .env itself.
// Paths are absolute so the root prisma.config.ts can re-export this file (Railway's pre-deploy
// command runs `prisma migrate deploy` from the repo root).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(here, '../../.env'); // the repo root's .env (absent in production)
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: path.join(here, 'prisma/schema.prisma'),
  migrations: { path: path.join(here, 'prisma/migrations') },
  // Fallback = the docker-compose database (same default as apps/worker/src/config/env.ts).
  // `generate` never connects, so Docker builds work without DATABASE_URL.
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://spotted:spotted@localhost:5432/spotted',
  },
});
