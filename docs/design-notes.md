# Design notes

Why the code looks the way it does: the measurements and decisions behind it. Built and run in
production from October to November 2026 (Railway, one worker, one dashboard, Postgres).

## What it found

Over 7 days the worker recorded **24,529 streams** in the Twitch and Kick categories of the small indie
games. Only **33%** of them had a title that a keyword search for the game would find (Twitch 33%,
Kick 33%; median per game 30%). Two out of three streams of a game never name it in the title.

That is the reason the tool exists: searching titles misses most coverage, so the worker reads each
game's **own category** (every stream there counts, whatever its title) and uses title matching only
where no category exists yet (new games and demos, found in the platforms' shared "Games + Demos"
category).

How recall moved as the matcher improved (re-matched over stored history with
`pnpm report:accuracy --rematch`, in-sample):

| Matcher | Recall |
|---|---|
| Plain whole-word keywords | 27% |
| + normalizer (Roman numerals, CJK/Latin boundaries, joined hashtags) | 30% |
| + reviewed aliases | 33% |

## Matching

- **Whole words, never substrings.** Single-word names like *PEAK* must not match "speaking".
  Multi-word keywords of ≥ 6 letters also match joined (`#NextStationIs`), but the joined form has
  to start and end on word boundaries (`next stationary` doesn't match `next station`).
- **Normalizer**: case, accents, Turkish letters, `™®©℠` (stripped *before* NFKD, which turns ™ into
  "TM"), punctuation, spacing. Standalone Roman numerals I–X become digits on both sides
  (*Schedule I* = *Schedule 1*). A word boundary is assumed where CJK/Hangul/Thai text meets Latin
  (`ラブ鯖SCUM`). Apostrophes become spaces (Turkish suffixes: `Peak'te`).
- **Keywords** come from the game's name (cleaned name, main title before `:`/` - `, joined dotted
  acronyms: `R.E.P.O.` → `repo`). **Aliases** are what people call it; **reject words** veto a match.
- **Generic words** (one common English word, a short single word, a number) can match but are
  never auto-approved: they always go to moderation.
- **Alias mining** (`pnpm aliases:suggest`) finds phrases that recur in category streams the matcher
  missed, scored against *other* games' streams. It mostly surfaces gameplay words (`driving`), so
  every suggestion is reviewed by hand.

## Polling Twitch and Kick

- **Pagination**: Twitch Helix returns short pages *mid-list* (measured 92, 97, 91, 94, 9, 0) and a
  cursor after the last real page, so a category only ends on an empty page or a missing cursor.
  Kick's v2 livestreams endpoint is oldest-first, so Kick pages use the API max (1000).
- **Request budget per cycle**: Twitch 300 (its bucket is 800 points/min per client id), Kick 100
  (self-imposed; Kick publishes no limit). When short: alert games' categories first, then the first
  page of each fallback category, then observe games, then the remaining fallback pages.
- **Categories** are looked up by name (Twitch 100 per request; Kick one per request, its `name`
  filter is a prefix search) and cached on the game; missing ones are retried every 6 h, and a daily
  readiness check also tries IGDB (Twitch categories come from IGDB).
- **Providers are isolated** (`Promise.allSettled`): one platform failing never stops the other.
  The Kick client is rebuilt and retried once on 401 and honours `Retry-After` once on 429.
- **Writes**: a re-seen stream is only written when peak, title or category changed, or every
  5 minutes (cuts writes about 6×). `lastSeenAt` is set explicitly, not `@updatedAt`, so a late
  notification never makes an ended stream look live.
- **Dedup lives in the database** (`@@unique([platform, streamId, gameId])`). Restarts and the
  brief overlap of two deploys never post twice; a unique-key race is treated as a re-sight.

## YouTube

- Not a stream provider: it is quota-scheduled. `search.list` has its own bucket of 100 calls/day;
  the worker budgets 90 searches and 9,000 units, counted in the database *before* each call, per
  Pacific-time day. One search per tick, alert games first; each game once a day.
- Search has no gaming scope, so "next station is" matched train announcements. **Gaming-context
  rule**: a text match needs YouTube's Gaming category or a gaming word (game, gameplay, let's play,
  игра, ゲーム, …) in the title, description or tags; a link to the game's Steam page always counts.
  On the first real run this cut one game's matches from 40 to 7 while distinctive names kept 93–100%.
- Channels with an approved video are followed through their public RSS feeds (no quota).
- **Policy**: API data is refreshed or removed within 30 days, descriptions are never stored, no
  metrics are derived from view counts. See [youtube-compliance.md](youtube-compliance.md).

## Coverage and moderation

- Every stream or video of an alert game becomes a **coverage item** with a snapshot (title,
  channel, thumbnail, viewers): streams end and videos get deleted, the record stays.
- Category match → auto-approved (optional per game); title or alias match → Discord queue with four
  buttons: Approve & Share, Approve Silently, Reject, Block channel. Rejected and blocked items are
  kept as labelled false positives.
- `moderate()` is the only entry point (a conditional update, so a second click is a no-op). Discord
  and the dashboard are both just front ends to it.
- The bot uses the **Gateway**, not an HTTP interactions endpoint: no public URL needed, and local
  testing works. Clicks are acknowledged immediately and the message edited afterwards, because
  doing the database work first missed Discord's 3-second window on half the first clicks.
- Posting is claimed with a 2-minute lease, so overlapping deploys never post twice. Items older
  than 24 h are never auto-posted (no flood after an outage).

## Multi-tenant

- `Game` is global (one per Steam app, polled once however many workspaces track it);
  `WorkspaceGame` holds each workspace's mode, keywords, aliases, reject words, channels and rules.
- A sighting exists if *any* tracker matches; a coverage item exists only for trackers whose *own*
  rules match. Otherwise one workspace's alias would flood another's queue.
- Every web read and write goes through `workspaceScope` (membership-checked); every change to
  tracking goes through `@spotted/core/storage/games`, where plan limits live.
- Plan limits: one alert game, 3 keywords, 5 aliases on the free plan. Aliases can't be a generic
  word or another known game's name, so a second game can't be smuggled in through them.
- The schema moved to multi-tenant with expand → backfill → contract migrations, so the old worker
  kept running while the new one deployed.

## Sign-in and onboarding

- **Better Auth, not Auth.js**: Auth.js's App Router version was still beta and its maintainers
  recommend Better Auth for new projects. Discord scopes are `identify guilds` only (no email; a
  placeholder address satisfies the user table). OAuth tokens are encrypted at rest.
- The wizard derives its step from the workspace (game → readiness → server → channels → test
  alert), so a workspace set up from the CLI only sees what it's missing.
- The bot asks only for View Channel, Send Messages and Embed Links. The invite carries a signed
  `state` (HMAC, 30 minutes) and the server is re-checked on return: the user manages it and the bot
  is in it.
- Abuse guards: minimum Discord account age to add a game, one workspace per user, one per Discord
  server, per-user rate limits, and a `MAX_USERS` sign-up switch with a waitlist.

## Operations

- **Never log secrets**: library errors embed credentials (Twurple token errors include
  `client_secret=`, pg errors can carry the database URL), so errors are logged only through
  `errorMessage()`, which redacts them.
- Worker memory stays flat: no unbounded in-memory caches, heartbeat statistics are SQL counts.
  The production image runs compiled JS with a 192 MB heap cap.
- **Cost**: about $3–5/month on Railway's Hobby plan. The bill is memory (worker ~250 MB, web
  ~110–170 MB, Postgres ~100–175 MB), not traffic; almost all load came from the 49 research games.
- Tests run against PGlite (in-process Postgres) behind a socket, through the real `pg` adapter:
  no Docker needed. Every network call and clock is injected and faked.

## Known gaps

- **Re-moderation**: `moderate()` only moves `pending` items; changing an already moderated item
  (e.g. rejecting an auto-approved stream) isn't supported.
- **Clip flood**: an auto-approving, busy alert game could post up to 300 Twitch clips per check.
- **Poison posts**: an item Discord permanently rejects is retried every cycle (no attempt counter).
- **Steam demos**: a video linking the *demo's* store page isn't a Steam-link match.
- **Noisy aliases on YouTube**: stream-friendly aliases (`bus driver`) match unrelated videos;
  stream-only aliases would help.
- A failed "category appeared" notice is logged, not retried.
- Railway reads pino's numeric `level` as info; emitting the label would make log filters work.
- Prisma is pinned to 7.10; move to 8 once it is stable.
