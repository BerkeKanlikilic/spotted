# Contributing to Spotted

Worker that polls Twitch + Kick every ~90s (and YouTube daily) for a **watchlist of games**, records
every sighting + creator in Postgres, and turns every stream/video of a workspace's `alert` game into a
**coverage item** moderated in Discord (category matches auto-approved, the rest queued with buttons).
`observe` games (the `research` workspace) are recorded silently to measure title-match recall.
Multi-tenant: global `Game`, per-workspace `WorkspaceGame`, users + memberships, a Next.js dashboard.
Why things are the way they are: `docs/design-notes.md`.

## Stack
| Concern | Choice / version |
|---|---|
| Runtime | Node 24 LTS (24.14.1 here), ESM (`"type": "module"`) |
| Language | TypeScript 7.0 (native `tsc`), `strict`, `noUncheckedIndexedAccess`, `module: nodenext` |
| Repo | pnpm workspace: `apps/worker`, `packages/core`, `packages/db`, `apps/web` |
| Twitch | Twurple 8.2 (`@twurple/auth` `AppTokenAuthProvider`, `@twurple/api`) |
| Kick | `@nekiro/kick-api` 3.0.1 on Kick's **v2** endpoints (v1 categories/livestreams are deprecated) |
| YouTube | Data API v3 over `fetch` with an API key (search.list, videos.list) + public channel RSS feeds |
| Discord | webhook (ops: heartbeat) + bot: `@discordjs/rest` 2.6.3, `@discordjs/ws` 2.0.4, `@discordjs/core` 2.6.0 (Gateway, intents 0) |
| DB | Prisma ORM **7.10.1** (pinned stable; 8.0 is still RC) + **PostgreSQL 18** via `@prisma/adapter-pg` |
| Tests DB | PGlite 0.5 (in-process Postgres) behind `@electric-sql/pglite-socket` → real `pg` adapter |
| Config | `zod` 4; repo-root `.env` loaded with Node's `process.loadEnvFile` (shell vars win; no dotenv) |
| Run / test / logs | `tsx` (dev), compiled `dist/` on plain `node` (prod), `vitest` 5, `pino` 10 |
| Sign-in | Better Auth (Discord provider, Prisma adapter) — not Auth.js, see docs/design-notes.md |
| Hosting | Any Docker host + Postgres 16+ (`Dockerfile` worker, `Dockerfile.web` dashboard); see README |
| Package manager | pnpm 9.15.9 (`packageManager` pinned — corepack in Docker would pick pnpm 10) |

## Commands
Root scripts delegate to the packages (`pnpm -F @spotted/worker …`). `docker compose up -d` (local Postgres) ·
`pnpm start` / `pnpm dev` (both run `prisma migrate deploy`) · `pnpm typecheck` · `pnpm test` ·
`pnpm build` (db → core → worker `dist/`) · `pnpm test:discord` · `pnpm check:providers ["Category"]` ·
`pnpm game add|list|disable|enable [--workspace <id>]` · `pnpm watchlist:suggest` / `watchlist:import <csv>` ·
`pnpm report:accuracy [--days 7] [--rematch]` · `pnpm report:title-only` · `pnpm report:keywords` ·
`pnpm game keyword|alias|reject add|rm <ref> "<text>"` · `pnpm aliases:suggest` / `aliases:import <csv>` ·
`pnpm game readiness <ref>` · `pnpm game channels|set <ref> …` · `pnpm block list|add|rm [--workspace <id>]` ·
`pnpm discord:channels` · `pnpm youtube status|run|videos|watch|unwatch` · `pnpm coverage:e2e seed|recheck|clean` ·
`pnpm db:migrate` · `pnpm db:studio` · `pnpm web` (dashboard dev server) · `pnpm workspace list|claim <ws> <discordId>` ·
`pnpm dev:session` (local DB only: a signed-in test session cookie for browser checks). `<ref>` = tracker id, game id or Steam app id.
Prod one-offs: run the compiled scripts in the worker container: `node apps/worker/dist/scripts/<script>.js …`.
Local worker while a deployed one runs: `DISCORD_BOT_TOKEN= YOUTUBE_API_KEY= pnpm start` (the root `.env` is always loaded).

## Structure
- `packages/db` (`@spotted/db`) — `prisma/schema.prisma` + `prisma/migrations/`, `prisma.config.ts` (absolute
  paths; the root `prisma.config.ts` re-exports it so `prisma migrate deploy` works from `/app`),
  `src/index.ts` (`createDb`/`getDb`, pg pool max 3, `onPoolError` hook; re-exports the generated client),
  `src/generated/prisma/` (gitignored; `postinstall` regenerates), `src/testing.ts` (`useTestDb`: PGlite
  with all migrations, re-seeds Plan `free` + Workspaces `default`/`research` after each truncate),
  `tests/migration.test.ts` (the multi-tenant expand migration on older-shaped data)
- `packages/core` (`@spotted/core/<module>`) — platform-agnostic, shared by worker and web: `types.ts`
  (contracts), `matcher.ts` (`normalize`, `gameMatcher`, `anyMatcher`, `matchesGame`, `isGenericKeyword`,
  `deriveKeywords`, `cleanGameName`), `common-words.ts`, `coverage.ts` (initial status, share rule,
  moderation actions, button ids), `video-matcher.ts` (Steam link > title > alias > description),
  `storage/games.ts` (global games + trackers: `listActiveGames`, `addGame`, `findTracker`, plan limit,
  settings, word lists, categories), `storage/coverage.ts` (`recordStreamCoverage`, `moderate()`, block
  rules, claims), `storage/dashboard.ts` (feed, stats, CSV export), `storage/tenant.ts` (`workspaceScope`: membership-checked access), `storage/users.ts`
  (`provisionDiscordUser` on first sign-in, `claimWorkspace`, `snowflakeTime`), `storage/steam-cache.ts`,
  `onboarding.ts` (wizard: `onboardingState`, `serverChoices`, `connectGuild`, `channelChoices`, `saveChannels`,
  `sendTestAlert`), `discord/` (`sync` (queue messages follow a dashboard moderation), `messages` (embeds/buttons from stored data), `api` (bot REST + the user's
  guilds via their token), `permissions` (Discord's overwrite algorithm, `BOT_PERMISSIONS` 19456), `invite`
  (bot invite URL, HMAC-signed `state`)), `readiness/` (`readiness`, `igdb`, `apis`), `steam/` (`store`:
  Steam store client, 1.6 s spacing, DB cache; `resolve`: Steam URL/app id → game, keyword suggestions),
  `platforms/` (`category` types, `twitch-catalog`, `kick-api` — used by readiness and the worker's providers),
  `lib/` (`logger`, `errors` (`errorMessage` = one line, secrets incl. DB passwords redacted), `sleep`,
  `csv` (tolerates Excel `;`/BOM), `load-env` (repo-root `.env`, found via `pnpm-workspace.yaml`))
- `apps/worker` (`@spotted/worker`) — `src/index.ts` (config → providers → bot (Gateway, retried) → poll loop
  (cycle → YouTube tick → publisher → heartbeat → readiness) → graceful shutdown
  (bot first)); `src/config/` (`load-env.ts`: `projectRoot` = apps/worker for CSVs/reports, `env.ts`: zod,
  `getEnv()`, `loadDatabaseUrl()`, `games.ts`: the example game for `check:providers` only — not seeded);
  `src/core/` (`poller.ts`: one cycle over global games, per-tracker matching, `PollerStore`;
  `schedule.ts`: loop, jitter, skip-if-running); `src/coverage/` (`publisher.ts`: queue posts + shares,
  claims, 24h max age, `CoverageChannel`/`CoverageStore`; `moderation.ts`: click → `moderate()`);
  `src/providers/` (`category-provider.ts`, `category-cache.ts`, `twitch.ts`, `kick.ts`, `index.ts`,
  `youtube.ts`); `src/youtube/` (`watcher.ts`, `quota.ts`); `src/storage/` (`sightings.ts`:
  `createPollerStore`, record/refresh + a coverage item per target tracker; `youtube.ts`; `heartbeat.ts`;
  `readiness.ts` (readiness store); `coverage-store.ts` (`CoverageStore` over core); `steam-cache.ts`);
  `src/notify/` (`discord.ts` ops webhook, `discord-bot.ts` bot REST + Gateway clicks via `answerClick`,
  `heartbeat.ts`); `src/readiness/` (`monitor.ts` daily re-check, `setup.ts` category notice text); `src/admin/` (`games.ts`, `watchlist.ts`, `aliases.ts`);
  `src/report/` (`accuracy.ts`, `rematch.ts`, `title-only.ts`); `scripts/` (one per CLI command);
  `tests/` (vitest, fakes for every network call); `watchlist.csv` / `aliases.csv` (reviewed lists,
  shipped in the image)
- `apps/web` (`@spotted/web`) — Next.js 16 App Router: `lib/auth.ts` (Better Auth, created lazily: env is read
  at request time, not at build), `lib/session.ts` (`getSession`, `requireUser`, `requireWorkspace` →
  `workspaceScope`; open workspace in the `spotted_workspace` cookie), `lib/db.ts`, `lib/env.ts` (zod),
  `proxy.ts` (optimistic cookie redirect only), `app/api/auth/[...all]` (Better Auth), `app/api/health`
  (DB ping, container health check), `app/page.tsx` (sign-in), `app/(app)/` (signed-in shell + pages),
  `app/(app)/onboarding/` (wizard page, server actions, `discord/callback` route for the bot invite),
  `app/(app)/coverage/` (feed, `actions.ts`: `moderateItem`, `export/route.ts`: CSV), `app/(app)/moderation/`,
  `app/(app)/settings/` (page + `actions.ts`), `components/coverage/`, `components/settings/`, `daily-chart.tsx`,
  `lib/coverage-filter.ts` (URL query ↔ filter), `components/onboarding/` (one component per step), `lib/discord.ts` (bot API; the user's guilds via
  `auth.api.getAccessToken`), `lib/steam.ts`, `lib/readiness.ts`, `components/ui/` (shadcn-style: button,
  card, badge, alert, input/select, tag input). Imports `@spotted/*` from `dist/` (Turbopack has no
  custom export conditions) → its `dev` script builds db + core first; `tsc` uses source via
  `customConditions`. `next.config.ts` loads the repo-root `.env`.
- `docs/youtube-compliance.md` — YouTube API policy summary (storage, quota) for the quota audit
- `Dockerfile` (multi-stage, node:24-trixie-slim + openssl; installs only `@spotted/worker...` + root, keeps
  the workspace layout under `/app`), `docker-compose.yml`, `tsconfig.base.json` (shared options),
  `tsconfig.json` (typecheck everything from source), per-package `tsconfig.build.json`, `vitest.config.ts`
- `Dockerfile.web` (builds db → core → Next standalone; runtime keeps `/app/apps/web/.next/standalone`
  at its build path because pnpm's node_modules there are absolute symlinks; never migrates)

## Contracts (packages/core/src/types.ts)
`Platform`, `GameMode`, `LiveStream` (`streamId` = dedup key), `Tracker` (one `WorkspaceGame`: workspace,
mode, keywords/aliases/rejectWords, `policy`), `TrackedGame` (global game: categories per platform +
`categoryCheckedAt`, active `trackers`), `ScanGame` / `ScanResult`, `StreamProvider { init(); scan(games) }` —
one call per cycle returns `resolved` lookups, `own` streams per game, `fallback` streams (fetched once),
`requests`. `PollerStore.record(game, stream, match, targets)` keeps the (global) sighting and one coverage
item per target (alert tracker that matches). `CoverageChannel { send; edit }` (Discord bot) and
`CoverageStore` feed the publisher.
Core decides: every tracker matches with its **own** rules. Own-category stream → `category` sighting,
`titleMatches` = any tracker's rules match; every alert tracker gets an item. Fallback stream → a
sighting if any tracker matches (strongest match recorded: name keyword over alias); an item for each
alert tracker whose own rules match. Coverage status (`core/coverage.ts`, per tracker): the workspace's
block rule → `blocked`; category + the tracker's `autoApproveCategoryMatches` → `auto_approved`; else
`pending`. Observe trackers never get items from streams (YouTube stores them as research data).
YouTube is **not** a `StreamProvider` (deliberately): it is quota-scheduled (daily searches + RSS), yields videos, and creates coverage items
directly — as a live provider it would have produced `Sighting`s and skewed the stream recall stats.
`Platform` stays the live platforms (`twitch`, `kick`); coverage rows use the string `'youtube'`.

## Conventions
- Relative imports use the `.js` suffix (nodenext ESM), even for `.ts` files. Workspace packages are
  imported by name without extension (`@spotted/db`, `@spotted/core/storage/games`); import order: `node:` →
  external → `@spotted/db` → `@spotted/core/*` → relative. Never import across packages by relative path.
- Workspace packages export source under the `@spotted/source` condition (`tsconfig.json`
  `customConditions`, vitest `resolve.conditions`, `tsx --conditions=@spotted/source`) and `dist/` by default;
  `packages/db` must never depend on `packages/core` (core depends on db).
- Every write path that adds or changes tracking (CLI, dashboard, bot) goes through
  `@spotted/core/storage/games` (plan limits live there). Web code reaches workspace data only through
  `workspaceScope` (`@spotted/core/storage/tenant`), never an unscoped query.
- **Never log secrets.** Log errors only via `errorMessage(err)` — library errors embed credentials
  (Twurple's token errors include `client_secret=` in the URL; pg errors can carry the DB URL).
- Config errors fail fast at startup; missing provider credentials only disable that provider.
- Providers are isolated (`Promise.allSettled`); a failed `init()` is retried next cycle.
- Dedup lives in the DB (`@@unique([platform, streamId, gameId])`); `notifiedAt` set only after Discord 200.
- Inject `fetch` / `sleep` / `now` / API facades for anything network- or time-related.
- Worker memory stays flat: no unbounded in-memory caches; aggregate in SQL in the worker
  (heartbeat); admin scripts may load rows.
- Tests: PGlite drops the connection after any SQL error — simulate DB errors, don't provoke them.
- Run `pnpm typecheck && pnpm test` before opening a pull request.
