import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// One .env at the repo root serves every app (Next itself only reads apps/web/.env*). Production
// has no .env: Railway sets the variables.
const repoRoot = path.resolve(process.cwd(), '../..');
const envFile = path.join(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const nextConfig: NextConfig = {
  // A self-contained server (server.js + traced node_modules) for the Docker image; tracing starts
  // at the repo root so the workspace packages (@spotted/core, @spotted/db) are included.
  output: 'standalone',
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  poweredByHeader: false,
};

export default createNextIntlPlugin()(nextConfig);
