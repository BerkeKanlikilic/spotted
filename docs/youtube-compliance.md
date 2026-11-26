# YouTube API compliance — spotted

Summary of how spotted uses the YouTube API Services and what it does to follow the
[YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies)
(read 2026-10-17; the page says *last updated 2026-10-15*). Written for the quota-extension audit.

## What we call

| Source | Calls | Quota |
|---|---|---|
| YouTube Data API v3, **API key only** (no OAuth, no user data) | `search.list` (`type=video`, `order=date`, `maxResults=50`, `publishedAfter`) — one per game per day | own bucket: 100 calls/day, 1 per call |
| | `videos.list` (`part=snippet,statistics`, ≤ 50 ids) — details of search results, and the refresh below | 1 unit per call, of 10,000/day |
| Public channel feeds `youtube.com/feeds/videos.xml?channel_id=…` | read every 90 min for channels with an approved video (or added by hand) | none |

Quota figures from the [quota calculator](https://developers.google.com/youtube/v3/determine_quota_cost):
`search.list` and `videos.insert` have their own buckets of 100 calls/day; everything else shares
10,000 units/day; quotas reset at **midnight Pacific Time**.

- The worker counts searches and units per Pacific-Time day in the database (`ApiQuota`) and stops
  at a safety margin: **90 searches, 9,000 units** (`YOUTUBE_SEARCHES_PER_DAY`, `YOUTUBE_UNITS_PER_DAY`).
  A call is counted before it is made (failed calls cost quota too). If Google still answers
  `quotaExceeded`, searching stops until the next Pacific day.
- Searches are spread out: at most one per poll cycle (~90 s), most overdue game first. With more
  games than daily searches, each game's interval stretches (`24 h × games / 90`).
- **One Google Cloud project, one key.** We never create extra projects to get more quota
  (Developer Policies, *Usage and Quotas*: more quota only via the API Compliance Audit).

## What we store, and for how long

Everything we get with the API key is **Non-Authorized Data**. Policy III.E.4: it may be stored
"for as long as is necessary … but not longer than 30 calendar days. After 30 calendar days, the API
Client must either delete or refresh the stored data", and statistics such as view counts must not
be stored for more than 30 days without the channel owner's authorization.

| Stored | Why | Retention |
|---|---|---|
| Video id, channel id | identify the item, dedup, refresh it | kept (see *Open questions*) |
| Title, channel name, thumbnail **URL** (no image is downloaded), view count, publish time, language | show the item to the game's developer | `apiFetchedAt` per item; **refreshed with `videos.list` after 25 days**. A video `videos.list` no longer returns (deleted, private) has its API data **removed**: title and channel name replaced by placeholders, thumbnail, views and language cleared (`apiDataRemovedAt`) |
| Channel name on the creator record | same | refreshed whenever the channel is seen (search, feed, item refresh); names not refreshed for 30 days are replaced by a placeholder |
| Description, tags, category id | only used in memory to match the game (name, Steam link, gaming context) | **not stored** |
| Our own data: which game, match source and keyword, moderation status and moderator, Discord message ids, block rules | the product | kept |

Data read from the public RSS feeds is handled exactly like API data (same refresh/removal), in good faith.

Implementation: `src/youtube/watcher.ts` (`refresh`), `src/storage/youtube.ts` (`applyRefresh`,
`scrubStaleChannels`), schema `CoverageItem.apiFetchedAt / apiDataRemovedAt`.

## Display

- Items are posted to the developer's Discord server (moderation queue, then a share channel) as
  embeds built from the stored snapshot, with the post's timestamp — historical data "presented
  accurately in context of time" (III.E.4). Every embed links to the video on YouTube.
- Thumbnails are YouTube's own URLs, unmodified (a query string is appended so Discord's cache
  fetches each item's own image).
- No YouTube audiovisual content is downloaded, cached or re-hosted (III.E.1).
- No new or derived metrics are computed from API data (III.E.4): the worker counts *our* items
  (found, approved, shared), never sums or ranks YouTube view counts.

## Open questions for the audit

1. **Aggregation (III.E.2).** The product shows a game developer the videos *about their own game*
   from any channel — a search use case. We do not aggregate API data to gain insight into YouTube's
   usage or business, and nothing is shown to anyone but the game's own workspace. Confirm this is
   acceptable as described.
2. **Ids after 30 days.** We keep video and channel ids (needed to refresh and to avoid duplicates)
   while everything else is refreshed or removed. Confirm ids may be kept.
3. **Users.** This round is single-tenant (the developer only). Before other users get access
   (next round): terms of use linking YouTube's Terms of Service, a privacy policy linking Google's
   Privacy Policy and describing this data (III.A), and deletion of a workspace's data when it leaves.

## Sources

- Developer Policies: <https://developers.google.com/youtube/terms/developer-policies>
- Quota costs: <https://developers.google.com/youtube/v3/determine_quota_cost>
- `search.list`: <https://developers.google.com/youtube/v3/docs/search/list>
- `videos.list`: <https://developers.google.com/youtube/v3/docs/videos/list>
- Required Minimum Functionality: <https://developers.google.com/youtube/terms/required-minimum-functionality>
- The dashboard's CSV export is a user's own copy of stored coverage: it holds what is stored at export time
  (titles and channel names already removed stay empty) and no derived metric. Viewer totals and creator
  rankings leave YouTube views out.
