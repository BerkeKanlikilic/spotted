import type { CoverageStatus } from '@spotted/core/coverage';
import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import { gameMatcher, normalize, type TitleMatch } from '@spotted/core/matcher';
import { isAlertGame, type GameMode, type LiveStream, type Platform, type ScanGame, type StreamProvider, type TrackedGame, type Tracker } from '@spotted/core/types';

/**
 * How a sighting qualified, and whether title matching alone would have caught it — by any
 * tracking workspace's rules (sightings are global research data).
 */
export interface SightingMatch {
  source: 'category' | 'title' | 'alias';
  titleMatches: boolean;
  /** The keyword the title matched (null: it didn't). */
  keyword: string | null;
  /** Matched only on generic keywords: never auto-approve. */
  needsModeration: boolean;
}

/** One alert tracker's own match of the stream: it gets a coverage item. */
export interface CoverageTarget {
  tracker: Tracker;
  match: SightingMatch;
}

/** Persistence the poller needs; implemented by storage/. */
export interface PollerStore {
  listActiveGames(): Promise<TrackedGame[]>;
  /**
   * Saves found categories (null = none on that platform); sets categoryCheckedAt when given.
   * Returns the platforms whose category appeared for a game that had been checked before.
   */
  saveCategories(gameId: string, found: Partial<Record<Platform, string | null>>, checkedAt: Date | null): Promise<Platform[]>;
  /**
   * Inserts a new sighting, or refreshes a known one (peak viewers, last seen), and keeps one
   * coverage item per target (alert trackers that match); `coverage` lists the statuses of items
   * created just now.
   */
  record(
    game: TrackedGame,
    stream: LiveStream,
    match: SightingMatch,
    targets: readonly CoverageTarget[],
  ): Promise<{ id: string; isNew: boolean; coverage: CoverageStatus[] }>;
}

export interface CycleSummary {
  games: number;
  candidates: number;
  matched: number;
  newSightings: number;
  /** Coverage items created (alert trackers): auto-approved and queued for moderation. */
  newCoverage: number;
  failedProviders: Platform[];
  requests: Partial<Record<Platform, number>>;
}

export interface PollerDeps {
  providers: StreamProvider[];
  store: PollerStore;
  logger: Logger;
  /** How often missing categories are looked up again (new games get categories after launch). */
  categoryRefreshMs?: number;
  /** A game that had no category on a platform now has one (it is scanned from this cycle on). */
  onCategoryAppeared?: (notice: CategoryNotice) => Promise<void>;
  now?: () => Date;
}

export interface CategoryNotice {
  game: { id: string; name: string; mode: GameMode };
  platform: Platform;
  categoryId: string;
  categoryName: string | null;
  /** Platforms still without a category for this game (title matching only there). */
  stillMissing: Platform[];
}

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * One poll cycle over every actively tracked game, each polled once however many workspaces track
 * it: providers scan (own categories + fallbacks once) → match each tracker with its own rules →
 * record (one sighting; a coverage item per matching alert tracker). Posting to Discord happens
 * after the cycle (coverage/publisher.ts). Never throws for provider errors.
 */
export class Poller {
  private readonly ready = new Set<StreamProvider>();

  constructor(private readonly deps: PollerDeps) {}

  async runCycle(): Promise<CycleSummary> {
    const { providers, store, logger } = this.deps;
    const now = (this.deps.now ?? (() => new Date()))();
    const games = await store.listActiveGames();
    const summary: CycleSummary = {
      games: games.length,
      candidates: 0,
      matched: 0,
      newSightings: 0,
      newCoverage: 0,
      failedProviders: [],
      requests: {},
    };
    if (games.length === 0) {
      logger.warn('no active games; add one with `pnpm game add --steam <appId>`');
      return summary;
    }

    const refreshMs = this.deps.categoryRefreshMs ?? SIX_HOURS;
    const due = new Set(
      games
        .filter((g) => !g.categoryCheckedAt || now.getTime() - g.categoryCheckedAt.getTime() >= refreshMs)
        .map((g) => g.id),
    );

    // Providers run concurrently and independently: one failing never blocks the others.
    const results = await Promise.allSettled(providers.map((p) => this.scanWith(p, games, due)));

    const found = new Map<string, Partial<Record<Platform, string | null>>>();
    for (const [i, result] of results.entries()) {
      const provider = providers[i]!;
      if (result.status === 'rejected') {
        summary.failedProviders.push(provider.platform);
        logger.error(
          { provider: provider.platform, err: errorMessage(result.reason) },
          'provider failed; skipped this cycle',
        );
        continue;
      }

      const scan = result.value;
      summary.requests[provider.platform] = scan.requests;
      for (const [gameId, categoryId] of scan.resolved) {
        found.set(gameId, { ...found.get(gameId), [provider.platform]: categoryId });
      }

      const fallbackTitles = scan.fallback.map((stream) => normalize(stream.title));
      for (const game of games) {
        const matchers = game.trackers.map((tracker) => ({ tracker, matches: gameMatcher(tracker) }));
        const byTracker = (title: string) => matchers.map(({ tracker, matches }) => ({ tracker, title: matches(title) }));
        const own = scan.own.get(game.id) ?? [];
        summary.candidates += own.length;
        for (const stream of own) {
          // A category match is trusted whatever keyword (if any) the title has: every alert
          // tracker gets it, with its own keyword (if any) noted.
          const results = byTracker(normalize(stream.title));
          const any = results.find((r) => r.title !== null)?.title ?? null;
          const targets = results.filter((r) => r.tracker.mode === 'alert').map((r) => ({ tracker: r.tracker, match: categoryMatch(r.title) }));
          await this.record(game, stream, categoryMatch(any), targets, summary);
        }
        for (const [j, stream] of scan.fallback.entries()) {
          const matched = byTracker(fallbackTitles[j]!).flatMap((r) => (r.title ? [{ tracker: r.tracker, match: titleMatch(r.title) }] : []));
          if (matched.length === 0) continue;
          // The sighting takes the strongest tracker match (a name keyword over an alias).
          const best = matched.find((m) => m.match.source === 'title') ?? matched[0]!;
          await this.record(game, stream, best.match, matched.filter((m) => m.tracker.mode === 'alert'), summary);
        }
      }
      summary.candidates += scan.fallback.length;
    }

    // A due game counts as checked only if every provider got through this cycle; otherwise the
    // lookups are retried next cycle (Twitch batches 100 names per request, so that is cheap).
    const allScanned = summary.failedProviders.length === 0;
    for (const game of games.filter((g) => due.has(g.id))) {
      const categories = found.get(game.id) ?? {};
      if (!allScanned && Object.keys(categories).length === 0) continue;
      const appeared = await store.saveCategories(game.id, categories, allScanned ? now : null);
      for (const platform of appeared) {
        const known = { ...game.categories, ...categories };
        await this.announce({
          game: { id: game.id, name: game.name, mode: isAlertGame(game) ? 'alert' : 'observe' },
          platform,
          categoryId: categories[platform]!,
          categoryName: null,
          stillMissing: providers.map((p) => p.platform).filter((p) => !known[p]),
        });
      }
    }

    return summary;
  }

  private async record(game: TrackedGame, stream: LiveStream, match: SightingMatch, targets: CoverageTarget[], summary: CycleSummary) {
    summary.matched++;
    const { isNew, coverage } = await this.deps.store.record(game, stream, match, targets);
    summary.newCoverage += coverage.length;
    if (!isNew) return;
    summary.newSightings++;
    this.deps.logger.info(
      {
        game: game.name,
        provider: stream.platform,
        source: match.source,
        channel: stream.channelName,
        title: stream.title,
        viewers: stream.viewerCount,
        ...(coverage.length > 0 && { coverage }),
      },
      'new stream sighted',
    );
  }

  private async announce(notice: CategoryNotice) {
    this.deps.logger.info(
      { game: notice.game.name, provider: notice.platform, id: notice.categoryId },
      'category appeared; tracking the whole category from now on',
    );
    try {
      await this.deps.onCategoryAppeared?.(notice);
    } catch (err) {
      this.deps.logger.error({ game: notice.game.name, err: errorMessage(err) }, 'category notice failed');
    }
  }

  /** Initializes a provider on first use (and again after a failed init) before scanning. */
  private async scanWith(provider: StreamProvider, games: TrackedGame[], due: Set<string>) {
    if (!this.ready.has(provider)) {
      await provider.init();
      this.ready.add(provider);
    }
    const scanGames: ScanGame[] = games
      .map((g) => {
        const categoryId = g.categories[provider.platform] ?? null;
        return {
          id: g.id,
          name: g.name,
          alert: isAlertGame(g),
          categoryId,
          resolveCategory: categoryId === null && due.has(g.id),
        };
      })
      .sort((a, b) => Number(b.alert) - Number(a.alert));
    return provider.scan(scanGames);
  }
}

// A category match is trusted whatever keyword (if any) the title has.
function categoryMatch(title: TitleMatch | null): SightingMatch {
  return { source: 'category', titleMatches: title !== null, keyword: title?.keyword ?? null, needsModeration: false };
}

function titleMatch(title: TitleMatch): SightingMatch {
  return { source: title.source, titleMatches: true, keyword: title.keyword, needsModeration: title.needsModeration };
}
