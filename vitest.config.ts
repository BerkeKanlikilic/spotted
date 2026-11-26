import { defineConfig } from 'vitest/config';

// Workspace imports resolve to TypeScript source ("@spotted/source" export condition), like
// `pnpm typecheck` and tsx. The rest are Vite's default server conditions.
const conditions = ['@spotted/source', 'module', 'node', 'development|production'];

// One run over every workspace package.
export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['apps/*/tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    env: { LOG_LEVEL: 'silent' },
  },
});
