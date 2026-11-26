import type { CoverageStatus } from '@spotted/core/coverage';
import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import { isAlertGame, searchPhrases, type TrackedGame, type Tracker } from '@spotted/core/types';
import { prepareVideo, videoMatcher, type PreparedVideo, type VideoMatch } from '@spotted/core/video-matcher';
import { IDS_PER_VIDEOS_CALL, searchQuery, YouTubeApiError, type FeedReader, type YouTubeApi, type YouTubeVideo } from '../providers/youtube.js';
import { quotaKey, searchIntervalHours, type QuotaBudget } from './quota.js';

export interface YouTubeGame extends TrackedGame {
  steamAppId: number | null;
  youtubeSearchedAt: Date | null;
  /** The shortest interval between searches of one game among its trackers' plans. */
  searchIntervalHours: number;
}

/** Persistence the watcher needs; implemented by storage/youtube.ts. */
export interface YouTubeStore {
  listGames(): Promise<YouTubeGame[]>;
  markSearched(gameId: string, at: Date): Promise<void>;
  getQuota(key: string): Promise<{ searches: number; units: number }>;
  addQuota(key: string, use: { searches?: number; units?: number }): Promise<void>;
  recordVideo(game: YouTubeGame, tracker: Tracker, video: YouTubeVideo, match: VideoMatch, now: Date): Promise<{ isNew: boolean; status: CoverageStatus | string }>;
  listFeedsDue(before: Date, limit: number): Promise<{ creatorId: string; channelId: string; rssCheckedAt: Date | null }[]>;
  markFeedChecked(creatorId: string, at: Date, channelTitle?: string): Promise<void>;
  listStaleVideos(before: Date, limit: number): Promise<string[]>;
  applyRefresh(ids: readonly string[], found: readonly YouTubeVideo[], now: Date): Promise<{ refreshed: number; removed: number }>;
  scrubStaleChannels(before: Date): Promise<number>;
}

/** One tracker's matcher: every workspace matches videos with its own keywords and reject words. */
interface GameMatcher {
  game: YouTubeGame;
  tracker: Tracker;
  match: (video: PreparedVideo) => VideoMatch | null;
  /** Without the gaming-context rule: pre-screens feed entries, whose category isn't known yet. */
  loose: (video: PreparedVideo) => VideoMatch | null;
}

export interface YouTubeTick {
  searches: number;
  units: number;
  feeds: number;
  videos: number; // candidates matched against every game
  newItems: number;
  refreshed: number;
  removed: number;
}

export interface YouTubeWatcherOptions {
  api: YouTubeApi;
  feed: FeedReader;
  store: YouTubeStore;
  logger: Logger;
  budget: QuotaBudget;
  /** Searches per tick (one tick per poll cycle), so a day's searches are spread out. */
  searchesPerTick?: number;
  /** How often each watched channel's feed is read. */
  feedIntervalMs?: number;
  feedsPerTick?: number;
  /** Stored API data older than this is refreshed (policy limit: 30 days). */
  refreshAfterMs?: number;
  now?: () => Date;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A search asks for videos since the last one minus this (the search index lags). */
const SEARCH_OVERLAP_MS = 6 * HOUR;
/** First search of a game / first read of a feed looks back this far. */
const FIRST_LOOKBACK_MS = 7 * DAY;
/** Feed entries are matched again for this long after a read (late-indexed uploads); dedup is in the DB. */
const FEED_OVERLAP_MS = DAY;
/** API data must be refreshed or deleted within 30 days; refresh after 25 to leave margin. */
const REFRESH_AFTER_MS = 25 * DAY;
/** Channel names nothing refreshed for 30 days are scrubbed. */
const CHANNEL_DATA_MAX_MS = 30 * DAY;
const PAUSE_AFTER_ERROR_MS = HOUR;

/**
 * YouTube as a coverage source. Each tick (once per poll cycle): read due channel feeds (no
 * quota unless an entry matches), run the most overdue daily search (one search.list + one
 * videos.list), and refresh stored API data that is getting old. Every candidate video is matched
 * against every game (Steam link > title > alias > description; text matches need a gaming
 * context) and becomes a coverage item directly.
 * Quota is counted per Pacific-Time day and never goes past the budget.
 */
export class YouTubeWatcher {
  private pausedUntil = 0;

  constructor(private readonly options: YouTubeWatcherOptions) {}

  private get now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  /** Never throws. */
  async tick(): Promise<YouTubeTick> {
    const summary: YouTubeTick = { searches: 0, units: 0, feeds: 0, videos: 0, newItems: 0, refreshed: 0, removed: 0 };
    const now = this.now;
    try {
      const games = await this.options.store.listGames();
      if (games.length === 0) return summary;
      const matchers: GameMatcher[] = games.flatMap((game) =>
        game.trackers.map((tracker) => {
          const rules = { ...tracker, steamAppId: game.steamAppId };
          return { game, tracker, match: videoMatcher(rules), loose: videoMatcher(rules, { requireGaming: false }) };
        }),
      );
      await this.readFeeds(now, matchers, summary);
      if (now.getTime() >= this.pausedUntil) {
        await this.search(now, games, matchers, summary);
        await this.refresh(now, summary);
      }
    } catch (err) {
      this.handleApiError(err, now);
    }
    if (summary.searches + summary.feeds + summary.refreshed + summary.removed > 0) {
      this.options.logger.info({ ...summary }, 'youtube tick');
    }
    return summary;
  }

  private handleApiError(err: unknown, now: Date) {
    const { logger } = this.options;
    if (err instanceof YouTubeApiError && err.quotaExceeded) {
      // Our count was off (e.g. the key is shared): stop for the rest of the quota day.
      void this.options.store.addQuota(quotaKey(now), { searches: this.options.budget.searches }).catch(() => undefined);
      logger.warn({ err: errorMessage(err) }, 'YouTube quota exceeded; no more searches until midnight Pacific');
      return;
    }
    this.pausedUntil = now.getTime() + PAUSE_AFTER_ERROR_MS;
    logger.error({ err: errorMessage(err) }, 'YouTube failed; pausing searches for an hour');
  }

  private async record(now: Date, video: YouTubeVideo, matchers: GameMatcher[], summary: YouTubeTick) {
    summary.videos++;
    const prepared = prepareVideo(video);
    for (const { game, tracker, match } of matchers) {
      const found = match(prepared);
      if (!found) continue;
      const { isNew, status } = await this.options.store.recordVideo(game, tracker, video, found, now);
      if (!isNew) continue;
      summary.newItems++;
      this.options.logger.info(
        { game: game.name, workspace: tracker.workspaceId, provider: 'youtube', source: found.source, channel: video.channelTitle, title: video.title, status },
        'new video found',
      );
    }
  }

  private async readFeeds(now: Date, matchers: GameMatcher[], summary: YouTubeTick) {
    const { store, feed, api, budget, logger } = this.options;
    const key = quotaKey(now);
    const due = await store.listFeedsDue(new Date(now.getTime() - (this.options.feedIntervalMs ?? 90 * 60 * 1000)), this.options.feedsPerTick ?? 10);
    for (const channel of due) {
      try {
        const entries = await feed(channel.channelId);
        const since = (channel.rssCheckedAt?.getTime() ?? now.getTime() - FIRST_LOOKBACK_MS) - FEED_OVERLAP_MS;
        // Feeds carry no category or tags: entries that would match some game get them from
        // videos.list (1 unit, only then) before the gaming-context rule decides.
        const candidates = entries.filter((e) => {
          const prepared = prepareVideo(e);
          return e.publishedAt.getTime() >= since && matchers.some((m) => m.loose(prepared) !== null);
        });
        let videos = candidates;
        if (candidates.length > 0 && now.getTime() >= this.pausedUntil && (await store.getQuota(key)).units + 1 <= budget.units) {
          await store.addQuota(key, { units: 1 });
          summary.units++;
          videos = await api.getVideos(candidates.slice(0, IDS_PER_VIDEOS_CALL).map((c) => c.id));
        }
        for (const video of videos) await this.record(now, video, matchers, summary);
        await store.markFeedChecked(channel.creatorId, now, entries[0]?.channelTitle);
        summary.feeds++;
      } catch (err) {
        logger.warn({ channel: channel.channelId, err: errorMessage(err) }, 'YouTube feed failed; retrying next interval');
        await store.markFeedChecked(channel.creatorId, now).catch(() => undefined);
      }
    }
  }

  private async search(now: Date, games: YouTubeGame[], matchers: GameMatcher[], summary: YouTubeTick) {
    const { store, api, budget, logger } = this.options;
    const key = quotaKey(now);
    const perTick = this.options.searchesPerTick ?? 1;
    const due = games
      .filter((g) => {
        if (!g.youtubeSearchedAt) return true;
        const hours = searchIntervalHours(g.searchIntervalHours, games.length, budget.searches);
        return now.getTime() - g.youtubeSearchedAt.getTime() >= hours * HOUR;
      })
      .sort((a, b) => Number(isAlertGame(b)) - Number(isAlertGame(a)) || (a.youtubeSearchedAt?.getTime() ?? 0) - (b.youtubeSearchedAt?.getTime() ?? 0));

    for (const game of due.slice(0, perTick)) {
      const used = await store.getQuota(key);
      if (used.searches >= budget.searches || used.units + 1 > budget.units) {
        logger.debug({ used, budget }, 'YouTube daily budget used up; next searches after midnight Pacific');
        return;
      }
      const query = searchQuery(searchPhrases(game.trackers)); // one search for every workspace tracking the game
      const since = game.youtubeSearchedAt ? new Date(game.youtubeSearchedAt.getTime() - SEARCH_OVERLAP_MS) : new Date(now.getTime() - FIRST_LOOKBACK_MS);
      await store.addQuota(key, { searches: 1 }); // counted before the call: a failed call costs quota too
      summary.searches++;
      const ids = await api.searchVideos(query, since);
      if (ids.length > 0) {
        await store.addQuota(key, { units: 1 });
        summary.units++;
        for (const video of await api.getVideos(ids.slice(0, IDS_PER_VIDEOS_CALL))) await this.record(now, video, matchers, summary);
      }
      await store.markSearched(game.id, now);
      logger.info({ game: game.name, results: ids.length }, 'youtube search done');
    }
  }

  /** Keeps stored API data under 30 days old: refresh it, or drop it if the video is gone. */
  private async refresh(now: Date, summary: YouTubeTick) {
    const { store, api, budget } = this.options;
    const key = quotaKey(now);
    const before = new Date(now.getTime() - (this.options.refreshAfterMs ?? REFRESH_AFTER_MS));
    const ids = await store.listStaleVideos(before, IDS_PER_VIDEOS_CALL);
    if (ids.length > 0 && (await store.getQuota(key)).units + 1 <= budget.units) {
      await store.addQuota(key, { units: 1 });
      summary.units++;
      const result = await store.applyRefresh(ids, await api.getVideos(ids), now);
      summary.refreshed += result.refreshed;
      summary.removed += result.removed;
    }
    await store.scrubStaleChannels(new Date(now.getTime() - CHANNEL_DATA_MAX_MS));
  }
}
