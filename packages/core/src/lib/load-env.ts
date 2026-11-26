// Side-effect module: loads the repo root's .env into process.env (variables already set in the
// shell win). Import it before anything that reads process.env. The repo root is the nearest
// folder up with pnpm-workspace.yaml — the same from src/ (tsx) and dist/ (compiled), and in the
// Docker image. No .env (production) = nothing to load.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function findRepoRoot(from: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

export const repoRoot = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

const envFile = repoRoot && path.join(repoRoot, '.env');
if (envFile && existsSync(envFile)) process.loadEnvFile(envFile);
