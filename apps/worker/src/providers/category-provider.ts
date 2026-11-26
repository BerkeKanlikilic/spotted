import type { Logger } from '@spotted/core/lib/logger';
import type { LiveStream, Platform, ScanGame, ScanResult, StreamProvider } from '@spotted/core/types';
import type { CategoryApi } from '@spotted/core/platforms/category';
import { CategoryCache, type Category } from './category-cache.js';

export type { CategoryApi };

/** The slice of a platform API a category-scanning provider needs — faked in tests. */
export interface CategoryProviderOptions<S> {
  api: CategoryApi<S>;
  fallbackCategories: string[];
  /** Max pages per fallback category per cycle. */
  pageCap: number;
  /** Max pages per game category per cycle. */
  ownPageCap?: number;
  /** Max API requests per cycle; a warning is logged from 80% on. */
  requestBudget: number;
  logger: Logger;
  categoryTtlMs?: number;
  now?: () => number;
}

const WARN_AT = 0.8;

/** Pages through one category, resumably, so a scan can take its first page now and the rest later. */
class Pager {
  private cursor: string | undefined;
  private pages = 0;
  done = false;
  readonly streams: LiveStream[] = [];

  constructor(
    readonly category: Category,
    private readonly cap: number,
  ) {}

  get capped(): boolean {
    return !this.done && this.pages >= this.cap;
  }

  async next(fetchPage: (categoryId: string, cursor?: string) => Promise<{ streams: LiveStream[]; cursor?: string }>) {
    const page = await fetchPage(this.category.id, this.cursor);
    this.pages++;
    this.streams.push(...page.streams);
    this.cursor = page.cursor;
    // Only an empty page or a missing cursor ends a category: Helix returns short pages
    // mid-list (measured 92, 97, 91, 94, 9, 0 for one category) and a cursor after the last one.
    if (!page.cursor || page.streams.length === 0) this.done = true;
  }
}

/**
 * Shared polling strategy for platforms with categories. Per cycle: look up missing game
 * categories (batched), scan every known game category (every stream there counts), and scan
 * the fallback categories once for all games (core keeps only title matches).
 *
 * Requests are capped per cycle. Priority when the budget runs short: alert games' categories,
 * then the first page of each fallback category, then observe games' categories, then the
 * remaining fallback pages — so the deepest fallback pages are what gets skipped.
 */
export abstract class CategoryProvider<S> implements StreamProvider {
  private readonly fallbacks: CategoryCache;
  private readonly ownPageCap: number;
  private used = 0;
  protected readonly log: Logger;

  protected constructor(
    readonly platform: Platform,
    private readonly options: CategoryProviderOptions<S>,
  ) {
    const log = options.logger.child({ provider: platform });
    this.log = log;
    this.ownPageCap = options.ownPageCap ?? 5;
    this.fallbacks = new CategoryCache(
      async (name) => {
        this.used++;
        return (await options.api.getCategoriesByName([name])).get(name) ?? null;
      },
      {
        ...(options.categoryTtlMs !== undefined && { ttlMs: options.categoryTtlMs }),
        ...(options.now && { now: options.now }),
        onResolved: (name, category) => {
          if (category) log.info({ category: category.name, id: category.id }, 'fallback category resolved');
          else log.warn({ category: name }, 'fallback category not found; ignoring it');
        },
      },
    );
  }

  protected abstract toLiveStream(stream: S): LiveStream;

  async init(): Promise<void> {
    await this.options.api.verifyAuth();
    for (const name of this.options.fallbackCategories) await this.fallbacks.resolve(name);
  }

  async scan(games: readonly ScanGame[]): Promise<ScanResult> {
    this.used = 0;
    const budget = this.options.requestBudget;
    const skipped = new Set<Pager>();

    const resolved = await this.resolveGameCategories(games.filter((g) => g.resolveCategory && !g.categoryId));

    // One pager per distinct category (two games could share one).
    const ownPagers = new Map<string, { pager: Pager; gameIds: string[]; alert: boolean }>();
    for (const game of games) {
      const categoryId = game.categoryId ?? resolved.get(game.id) ?? null;
      if (!categoryId) continue;
      const entry = ownPagers.get(categoryId) ?? {
        pager: new Pager({ id: categoryId, name: game.name }, this.ownPageCap),
        gameIds: [],
        alert: false,
      };
      entry.gameIds.push(game.id);
      entry.alert ||= game.alert;
      ownPagers.set(categoryId, entry);
    }

    const fallbackPagers: Pager[] = [];
    for (const name of this.options.fallbackCategories) {
      const category = this.used < budget ? await this.fallbacks.resolve(name) : null;
      if (category) fallbackPagers.push(new Pager(category, this.options.pageCap));
    }

    const fetchPage = async (categoryId: string, cursor?: string) => {
      this.used++;
      const page = await this.options.api.getLiveStreams(categoryId, cursor);
      return {
        streams: page.streams.map((s) => this.toLiveStream(s)),
        ...(page.cursor && { cursor: page.cursor }),
      };
    };
    const drain = async (pagers: Pager[], maxPages = Infinity) => {
      for (const pager of pagers) {
        for (let n = 0; n < maxPages && !pager.done && !pager.capped; n++) {
          if (this.used >= budget) {
            skipped.add(pager);
            break;
          }
          await pager.next(fetchPage);
        }
      }
    };

    const own = [...ownPagers.values()];
    await drain(own.filter((e) => e.alert).map((e) => e.pager));
    await drain(fallbackPagers, 1);
    await drain(own.filter((e) => !e.alert).map((e) => e.pager));
    await drain(fallbackPagers);

    for (const pager of [...own.map((e) => e.pager), ...fallbackPagers]) {
      if (pager.capped) {
        this.log.warn(
          { category: pager.category.name, streams: pager.streams.length },
          'page cap hit; the rest of this category was not scanned this cycle',
        );
      }
    }
    if (skipped.size > 0) {
      this.log.warn(
        { requests: this.used, budget, skippedCategories: skipped.size },
        'request budget exhausted; skipped the lowest-priority pages this cycle',
      );
    } else if (this.used >= budget * WARN_AT) {
      this.log.warn({ requests: this.used, budget }, 'request budget nearly used up this cycle');
    }

    const ownStreams = new Map<string, LiveStream[]>();
    for (const { pager, gameIds } of own) {
      const streams = dedupe(pager.streams);
      for (const gameId of gameIds) ownStreams.set(gameId, streams);
    }
    return {
      resolved,
      own: ownStreams,
      fallback: dedupe(fallbackPagers.flatMap((p) => p.streams)),
      requests: this.used,
    };
  }

  /** Batched name lookups, within the budget; games not looked up are absent from the result. */
  private async resolveGameCategories(games: readonly ScanGame[]): Promise<Map<string, string | null>> {
    const resolved = new Map<string, string | null>();
    const size = this.options.api.namesPerLookup;
    for (let i = 0; i < games.length && this.used < this.options.requestBudget; i += size) {
      const batch = games.slice(i, i + size);
      this.used++;
      const found = await this.options.api.getCategoriesByName(batch.map((g) => g.name));
      for (const game of batch) {
        const category = found.get(game.name) ?? null;
        resolved.set(game.id, category?.id ?? null);
        if (category) this.log.info({ game: game.name, category: category.name, id: category.id }, 'game category resolved');
      }
    }
    const missing = games.filter((g) => resolved.get(g.id) === null).map((g) => g.name);
    if (missing.length > 0) {
      this.log.info({ games: missing }, 'no category yet; title-matching fallback categories for these');
    }
    return resolved;
  }
}

// Paging while viewer counts change can return a stream twice.
function dedupe(streams: LiveStream[]): LiveStream[] {
  return [...new Map(streams.map((s) => [s.streamId, s])).values()];
}
