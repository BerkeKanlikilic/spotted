# Spotted

**Find every stream and video of your game on Twitch, Kick and YouTube, and moderate it from Discord.**

Built for small indie games. A worker polls Twitch and Kick every ~90 seconds and YouTube once a day,
records every stream, video, clip and creator in Postgres, and turns coverage of your game into a
**Discord moderation queue**: approve and share it to a channel, approve silently, reject, or block
the creator. A Next.js dashboard lets anyone sign in with Discord, set up their game in five steps,
and browse, moderate and export their coverage.

> **Why:** across 24,529 streams in the Twitch/Kick categories of the indie games it tracked over a week, only
> **1 in 3** mentioned the game in its title. Searching titles misses most coverage, so Spotted reads
> each game's own category and uses title matching only where there is no category yet.
> Details and measurements: [docs/design-notes.md](docs/design-notes.md).

**Status:** finished and not actively maintained. It ran in production from October to November
2026 (about $3–5/month on Railway). Use it, fork it, host it however you like ([MIT](LICENSE)).

![Overview: approved coverage per day by platform, and the top creators](docs/screenshots/overview.png)

| Moderation queue | Coverage feed |
|---|---|
| ![Pending items with Approve & Share, Approve Silently, Reject and Block](docs/screenshots/moderation.png) | ![Every stream, video and clip found, with filters and CSV export](docs/screenshots/coverage.png) |

<sub>Screenshots use demo data: the channels and their streams are made up.</sub>

## Features

- **Twitch + Kick live streams**: every stream in the game's own category, plus title matches in
  "Games + Demos" for games without a category yet. Dedup in the database, so restarts never post twice.
- **YouTube**: a daily search per game within the free API quota, plus RSS feeds of channels that
  covered the game before. A gaming-context rule keeps "next station is" train videos out.
- **Twitch clips** of the game (or of approved streamers' streams when there's no category).
- **Matching that copes with real titles**: whole words only (*PEAK* doesn't match "speaking"),
  hashtags (`#NextStationIs`), accents, `™`, Roman numerals (*Schedule I* = *Schedule 1*), CJK text
  next to Latin; per-game aliases and reject words.
- **Discord moderation** with buttons, over the Gateway: no public URL needed. Block rules per channel.
- **Dashboard**: overview stats, coverage feed with filters and CSV export, moderation, settings.
- **Category readiness**: tells you whether your game has an IGDB entry and Twitch/Kick categories,
  and how to get them; announces in Discord when a category appears.
- **Multi-tenant**: workspaces, plan limits, abuse guards, English + Turkish UI.
- **Research tooling**: recall reports, rematch of history against the current matcher, alias mining.

## How it works

```
Twitch / Kick (every ~90 s) ─┐                         ┌─ Discord bot: moderation queue + shares
YouTube (daily search, RSS) ─┼─► worker ─► Postgres ◄──┤
Twitch clips ────────────────┘                         └─ Next.js dashboard (sign in with Discord)
```

A **game** is global (one per Steam app, polled once however many workspaces track it). Each
**workspace** tracks it with its own mode, keywords, aliases, reject words, Discord channels and
block rules. Modes:

- `alert`: every match becomes a **coverage item**. Category matches are auto-approved (optional),
  title/alias matches go to the moderation queue.
- `observe`: recorded silently (the `research` workspace), used to measure title-match recall.

Repo layout (pnpm workspace):

| Package | What's in it |
|---|---|
| `apps/worker` | poller, Twitch/Kick/YouTube providers, clips, Discord bot, admin CLI scripts |
| `apps/web` | Next.js 16 dashboard: sign-in, onboarding wizard, coverage, moderation, settings, landing page |
| `packages/core` | matcher, coverage rules, moderation, plan limits, tenant scope, Discord messages |
| `packages/db` | Prisma schema, migrations, client |

## Quick start (local)

Requires Node 24 LTS, pnpm (`corepack enable`) and Docker.

```bash
pnpm install
docker compose up -d        # local Postgres 18
cp .env.example .env        # then fill it in (below)
pnpm check:providers        # checks Twitch/Kick credentials without touching the database
pnpm start                  # applies migrations, then runs the worker (Ctrl+C stops it cleanly)
pnpm web                    # dashboard on http://localhost:3000
```

Then add your game: in the dashboard (sign in → onboarding), or from the CLI:

```bash
pnpm game add --steam <app id> --mode alert --workspace default
pnpm workspace claim default <your Discord user id>   # so your sign-in lands in "default"
```

`pnpm test` runs the whole suite without Docker (an in-process Postgres, PGlite); `pnpm typecheck`
checks everything.

### Credentials

| Variable | Where to get it |
|---|---|
| `TWITCH_CLIENT_ID` / `_SECRET` | [dev.twitch.tv/console](https://dev.twitch.tv/console) → Register Your Application (redirect `http://localhost`, *Confidential*) → New Secret. Also used for IGDB. |
| `KICK_CLIENT_ID` / `_SECRET` | [kick.com/settings/developer](https://kick.com/settings/developer) → create an app (no scopes; app access token) |
| `DISCORD_WEBHOOK_URL` | **Required.** An ops channel for the daily heartbeat: channel → Integrations → Webhooks → New Webhook |
| `DISCORD_BOT_TOKEN` | The bot that posts coverage and takes button clicks ([Discord setup](#discord-setup)) |
| `DISCORD_CLIENT_ID` / `_SECRET` | Same Discord application → OAuth2 (dashboard sign-in) |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` (one per environment) |
| `BETTER_AUTH_URL` | The dashboard's public URL (default `http://localhost:3000`) |
| `YOUTUBE_API_KEY` | Google Cloud → enable *YouTube Data API v3* → Credentials → API key restricted to that API |
| `DATABASE_URL` | The default points at the docker-compose database |

A platform with blank credentials is skipped with a warning; everything else is optional and
documented in [.env.example](.env.example) (poll interval, quotas, clip budget, abuse guards).

If `discord.com` is blocked on your network, use Node's built-in proxy support:
`NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://host:port pnpm start`.

**Running a local worker while a deployed one runs?** Blank the bot token and YouTube key
(`DISCORD_BOT_TOKEN= YOUTUBE_API_KEY= pnpm start`): the repo-root `.env` is always loaded, and two
workers with the same bot token both receive the button clicks.

### Discord setup

1. [discord.com/developers/applications](https://discord.com/developers/applications) → New
   Application → **Bot** → Reset Token → `DISCORD_BOT_TOKEN`. No privileged intents.
   Turn **Public Bot** on if other people's servers should be able to add it.
2. **OAuth2 → Redirects**, for each dashboard URL (`http://localhost:3000`, your domain):
   - `<base>/api/auth/callback/discord` (sign-in)
   - `<base>/onboarding/discord/callback` (back from adding the bot; or set
     `DISCORD_INVITE_REDIRECT=off` and use the wizard's *Check again* button)
3. The onboarding wizard invites the bot with View Channel, Send Messages and Embed Links, and lets
   you pick a (private) moderation channel and share channels. Without the dashboard:

```bash
pnpm discord:channels                     # the bot's servers and channel ids
pnpm game channels <ref> --moderation <id> --streams <id> --videos <id> --fallback <id>
pnpm game set <ref> --min-viewers 0 --auto-approve-category on
```

## Coverage and moderation

- **Category match** → `auto_approved`, posted to the stream share channel once its peak viewers
  reach the game's `minViewers`. Turn it off per game with `--auto-approve-category off`.
- **Title / alias match** → `pending`, posted to the **moderation channel** with four buttons:
  **Approve & Share**, **Approve Silently**, **Reject**, **Block** (the channel never reaches the
  queue again). The dashboard's Moderation page does the same; each place updates the other.
- Nothing is deleted: rejected and blocked items are labelled false positives. Only approved items
  count in stats. Items older than 24 h are never auto-posted (no flood after an outage).

End-to-end check on a test server, with the worker running:

```bash
pnpm coverage:e2e seed      # 4 [TEST] title matches → moderation, 1 category match → streams
pnpm coverage:e2e recheck   # blocked channels stream again → must stay blocked
pnpm coverage:e2e clean
```

## CLI

`<ref>` is a tracker id, a game id or a Steam app id; `--workspace <id>` picks the workspace.

```bash
pnpm game add --steam <app id> [--keywords "foo bar, foobar"] [--mode alert|observe]
pnpm game list | disable <ref> | enable <ref>
pnpm game keyword|alias|reject add|rm <ref> "<text>"
pnpm game readiness <ref>                  # IGDB / Twitch / Kick category check, with next steps
pnpm block list | add <platform> <channelId> | rm <ruleId>
pnpm youtube status | run --ticks 3 | videos --days 7 | watch <channel> | unwatch <channel>
pnpm workspace list | claim <workspace> <discordId>
pnpm db:studio                             # browse the database
pnpm dev:session                           # local DB only: a session cookie for a test user
```

Words are compared by normalized form (`Sausage-Game` = `sausage game`) and always match on word
boundaries. A single common word is *generic*: it matches but never auto-approves.

### Research: measuring recall

The `research` workspace holds `observe` games: recorded, never posted. With those:

```bash
pnpm watchlist:suggest                     # Twitch top games → indie games on Steam → CSV to review
pnpm watchlist:import watchlist.csv        # the reviewed list used in production (49 games)
pnpm report:accuracy [--days 7]            # title-match recall per platform, game, language
pnpm report:accuracy --rematch             # recorded recall vs the current matcher, over history
pnpm report:title-only                     # streams found only by title, to hand-check
pnpm aliases:suggest                       # phrases recurring in missed streams → CSV to review
pnpm aliases:import aliases.csv            # the reviewed aliases used in production
pnpm report:keywords                       # which words produce items, per workspace
```

`--rematch` is how a matcher change is measured before deploying. Reports go to `apps/worker/reports/`.

## Deploying

Two images, configured only by environment variables; any Docker host plus Postgres 16+ works.

| Image | Runs | Notes |
|---|---|---|
| `Dockerfile` | the worker | runs `prisma migrate deploy`, then the worker. No HTTP port; Discord clicks arrive over the Gateway. Heap capped at 192 MB. |
| `Dockerfile.web` | the dashboard | Next.js standalone on port 3000, health check at `/api/health`. Never migrates (the worker does). |

Both need `DATABASE_URL`; the worker needs the platform credentials and `DISCORD_WEBHOOK_URL`, the
dashboard `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, the Discord client id/secret and bot token, and
the Twitch/Kick credentials for the readiness step.

**On Railway** (what production used, Hobby plan): one project with Postgres and two services from
this repo, `worker` (Dockerfile path `Dockerfile`) and `web` (`Dockerfile.web`, generate a domain,
target port 3000). Set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}` (the private URL); shared
variables can reference each other (`${{worker.DISCORD_BOT_TOKEN}}`). Keep one replica of each:
moderation clicks and rate limits assume a single worker and a single web instance. Enable daily
Postgres backups. Run one-off commands in the container:
`railway ssh -- node apps/worker/dist/scripts/game.js list`.

## What the logs mean

- `cycle done`: one line per cycle: games, candidates, matches, new sightings and coverage,
  requests per platform, and what was published.
- `new stream sighted` / `coverage queued for moderation` / `coverage shared` / `coverage moderated`.
- `Discord bot connected`: the Gateway is up (button clicks work).
- `request budget nearly used up`: a cycle approached its API budget (Twitch 300, Kick 100 requests).
- `youtube search done` / `YouTube quota exceeded`; `category appeared`: a game got a category.
- `heartbeat sent`: the daily Discord status message. No heartbeat means the worker is down.

## More

- [docs/design-notes.md](docs/design-notes.md): measurements, decisions, known gaps
- [docs/youtube-compliance.md](docs/youtube-compliance.md): how YouTube API data is stored and refreshed
- [CONTRIBUTING.md](CONTRIBUTING.md): structure, contracts and code conventions

The landing page, privacy policy and terms in `apps/web` are drafts with `[placeholders]`: fill them
in, or replace them, before running a public instance.

## License

[MIT](LICENSE) © 2026 Berke Kanlıkılıç
