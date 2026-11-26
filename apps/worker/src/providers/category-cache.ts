import type { Category } from '@spotted/core/platforms/category';

export type { Category };

const SIX_HOURS = 6 * 60 * 60 * 1000;

export interface CategoryCacheOptions {
  ttlMs?: number;
  now?: () => number;
  /** Called after every actual lookup (first resolve and each TTL refresh). */
  onResolved?: (name: string, category: Category | null) => void;
}

/**
 * Resolves category names to platform categories, caching hits *and* misses for `ttlMs`
 * (default 6h) so a category created after the demo launch is picked up on the next refresh.
 * Lookup errors are not cached; they propagate and the next cycle tries again.
 */
export class CategoryCache {
  private readonly entries = new Map<string, { category: Category | null; resolvedAt: number }>();

  constructor(
    private readonly lookup: (name: string) => Promise<Category | null>,
    private readonly options: CategoryCacheOptions = {},
  ) {}

  async resolve(name: string): Promise<Category | null> {
    const now = (this.options.now ?? Date.now)();
    const cached = this.entries.get(name);
    if (cached && now - cached.resolvedAt < (this.options.ttlMs ?? SIX_HOURS)) return cached.category;

    const category = await this.lookup(name);
    this.entries.set(name, { category, resolvedAt: now });
    this.options.onResolved?.(name, category);
    return category;
  }
}
