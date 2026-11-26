// The Prisma CLI run from the repo root (Railway's pre-deploy `node node_modules/prisma/build/index.js
// migrate deploy`, the image's start command) uses the database package's config.
export { default } from './packages/db/prisma.config.ts';
