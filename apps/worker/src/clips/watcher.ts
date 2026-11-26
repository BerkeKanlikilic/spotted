import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import { isAlertGame, type TrackedGame, type Tracker } from '@spotted/core/types';
import type { ClipPage, ClipWindow, TwitchClip, TwitchClipApi } from '../providers/twitch.js';

/** A game with a Twitch category: its clips are fetched by category. */
export interface ClipGame extends TrackedGame {
  twitchCategoryId: string;
  clipsCheckedAt: Date | null;
}

/** An approved stream of a game without a category: its clips are the broadcaster's, in the stream's window. */
export interface ClipStream {
  itemId: string;
  gameId: string;
  tracker: Tracker;
  broadcasterId: string;
  startedAt: Date;
  lastSeenAt: Date;
}

/** Persistence the watcher needs; implemented by storage/clips.ts. */
export interface ClipStore {
  listGames(): Promise<ClipGame[]>;
  /** Approved Twitch streams of category-less games, started since `since`, not checked since `checkedBefore`. */
  listStreams(since: Date, checkedBefore: Date, limit: number): Promise<ClipStream[]>;
  /** One coverage item per clip and tracker (dedup in the DB); true when created now. */
  recordClip(gameId: string, tracker: Tracker, clip: TwitchClip, source: 'category' | 'creator_stream', now: Date): Promise<boolean>;
  markGameChecked(gameId: string, at: Date): Promise<void>;
  markStreamChecked(itemId: string, at: Date): Promise<void>;
}

export interface ClipTick {
  requests: number;
  clips: number; // candidates seen
  newItems: number;
}

export interface ClipWatcherOptions {
  api: TwitchClipApi;
  store: ClipStore;
  logger: Logger;
  /** How often each game (and each recent stream) is checked. */
  intervalMs: number;
  now?: () => Date;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A check asks for clips since the last one minus this: a clip can show up in the API late. */
const OVERLAP_MS = HOUR;
/** The first check of a game looks back this far (older items wouldn't be posted anyway). */
const FIRST_LOOKBACK_MS = DAY;
/** Clips can be cut from a VOD after the stream: its window is re-checked for this long. */
const STREAM_CHECK_MS = 3 * DAY;
/** Clips cut right at the end of a stream fall slightly after its last sighting. */
const STREAM_END_MARGIN_MS = 10 * 60 * 1000;
const PAGES = { alert: 3, observe: 1 } as const;
/** Observe games are research data: a few top clips per check keep the database's growth flat. */
const OBSERVE_CLIPS = 10;
const STREAMS_PER_TICK = 10;
const PAUSE_AFTER_ERROR_MS = 15 * 60 * 1000;

/**
 * Twitch clips as a coverage source. Runs after each poll cycle on the Twitch requests the cycle
 * left over, so streams always go first. Games with a category: clips by game id every
 * `intervalMs`, for every tracker (alert games first, observe games are research data, like
 * YouTube's). Results come by view count and Twitch stops at about 1,000, so a busy game keeps its
 * most-viewed clips of the window. Games without a category: clips of the broadcasters of approved
 * streams, within that stream's time; those need moderation.
 */
export class ClipWatcher {
  private pausedUntil = 0;

  constructor(private readonly options: ClipWatcherOptions) {}

  /** `budget` = Twitch requests this tick may use. Never throws. */
  async tick(budget: number): Promise<ClipTick> {
    const summary: ClipTick = { requests: 0, clips: 0, newItems: 0 };
    const now = (this.options.now ?? (() => new Date()))();
    if (budget <= 0 || now.getTime() < this.pausedUntil) return summary;
    try {
      await this.checkGames(now, budget, summary);
      await this.checkStreams(now, budget, summary);
    } catch (err) {
      this.pausedUntil = now.getTime() + PAUSE_AFTER_ERROR_MS;
      this.options.logger.warn({ err: errorMessage(err) }, 'Twitch clips failed; pausing them for 15 minutes');
    }
    return summary;
  }

  private async checkGames(now: Date, budget: number, summary: ClipTick) {
    const { store, api, intervalMs } = this.options;
    const due = (await store.listGames())
      .filter((g) => !g.clipsCheckedAt || now.getTime() - g.clipsCheckedAt.getTime() >= intervalMs)
      .sort((a, b) => Number(isAlertGame(b)) - Number(isAlertGame(a)) || (a.clipsCheckedAt?.getTime() ?? 0) - (b.clipsCheckedAt?.getTime() ?? 0));
    for (const game of due) {
      const alert = isAlertGame(game);
      const pages = alert ? PAGES.alert : PAGES.observe;
      // A game is only marked checked with every page it gets, so it never needs a partial window.
      if (summary.requests + pages > budget) return;
      const from = game.clipsCheckedAt ? new Date(game.clipsCheckedAt.getTime() - OVERLAP_MS) : new Date(now.getTime() - FIRST_LOOKBACK_MS);
      const window = { from, to: now };
      let cursor: string | undefined;
      for (let page = 0; page < pages; page++) {
        const result: ClipPage = await api.getClipsForGame(game.twitchCategoryId, window, cursor);
        summary.requests++;
        for (const clip of alert ? result.clips : result.clips.slice(0, OBSERVE_CLIPS)) {
          summary.clips++;
          for (const tracker of game.trackers) if (await store.recordClip(game.id, tracker, clip, 'category', now)) summary.newItems++;
        }
        cursor = result.cursor;
        if (!cursor) break;
      }
      await store.markGameChecked(game.id, now);
    }
  }

  private async checkStreams(now: Date, budget: number, summary: ClipTick) {
    const { store, api, intervalMs } = this.options;
    const left = Math.min(budget - summary.requests, STREAMS_PER_TICK);
    if (left <= 0) return;
    const streams = await store.listStreams(new Date(now.getTime() - STREAM_CHECK_MS), new Date(now.getTime() - intervalMs), left);
    for (const stream of streams) {
      const window: ClipWindow = { from: stream.startedAt, to: new Date(stream.lastSeenAt.getTime() + STREAM_END_MARGIN_MS) };
      const { clips } = await api.getClipsForBroadcaster(stream.broadcasterId, window);
      summary.requests++;
      for (const clip of clips) {
        summary.clips++;
        if (await store.recordClip(stream.gameId, stream.tracker, clip, 'creator_stream', now)) summary.newItems++;
      }
      await store.markStreamChecked(stream.itemId, now);
    }
  }
}
