# spotted worker (pnpm workspace: apps/worker + packages/core + packages/db).
# Build: docker build -t spotted .
# Runs `prisma migrate deploy`, then the worker on plain node. Config comes from env vars only.

FROM node:24-trixie-slim AS base
WORKDIR /app
# Prisma 7's schema engine (used by `migrate deploy`) is a native binary that links OpenSSL;
# slim images don't ship it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable

FROM base AS build
# Every workspace manifest (the lockfile covers them all); only the worker and what it depends on
# is installed. Install scripts must run: @spotted/db's postinstall generates the Prisma client,
# @prisma/engines downloads the schema engine for this platform.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
ENV WORKER="--filter=@spotted/worker... --filter=spotted"
RUN pnpm install --frozen-lockfile $WORKER
COPY tsconfig.base.json ./
COPY packages/db/tsconfig.build.json packages/db/
COPY packages/db/src packages/db/src
COPY packages/core/tsconfig.build.json packages/core/
COPY packages/core/src packages/core/src
COPY apps/worker/tsconfig.build.json apps/worker/
COPY apps/worker/src apps/worker/src
COPY apps/worker/scripts apps/worker/scripts
# Builds db → core → worker (topological order), then drops devDependencies.
RUN pnpm $WORKER build && pnpm install --frozen-lockfile --prod $WORKER

FROM base AS runtime
ENV NODE_ENV=production
# Small heap cap keeps RSS (= Railway memory cost) low; the worker needs far less.
ENV NODE_OPTIONS=--max-old-space-size=192
COPY --from=build --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/prisma.config.ts ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages/db/package.json /app/packages/db/prisma.config.ts packages/db/
COPY --from=build --chown=node:node /app/packages/db/prisma packages/db/prisma
COPY --from=build --chown=node:node /app/packages/db/node_modules packages/db/node_modules
COPY --from=build --chown=node:node /app/packages/db/dist packages/db/dist
COPY --from=build --chown=node:node /app/packages/core/package.json packages/core/
COPY --from=build --chown=node:node /app/packages/core/node_modules packages/core/node_modules
COPY --from=build --chown=node:node /app/packages/core/dist packages/core/dist
COPY --from=build --chown=node:node /app/apps/worker/package.json apps/worker/
COPY --from=build --chown=node:node /app/apps/worker/node_modules apps/worker/node_modules
COPY --from=build --chown=node:node /app/apps/worker/dist apps/worker/dist
COPY --chown=node:node apps/worker/watchlist.csv apps/worker/aliases.csv apps/worker/
# One-off admin commands run here via `railway ssh` (e.g. the report writes apps/worker/reports).
RUN chown node:node /app /app/apps/worker
USER node
# `prisma migrate deploy` runs from /app through the root prisma.config.ts (Railway's pre-deploy
# command does the same). exec: node becomes PID 1 and receives SIGTERM directly.
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && exec node apps/worker/dist/src/index.js"]
