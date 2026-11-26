/** A platform's own category for a game (Twitch "game", Kick "category"). */
export interface Category {
  id: string;
  name: string;
}

/** What a live platform's API offers the poller and the readiness check. */
export interface CategoryApi<S> {
  /** Max names per `getCategoriesByName` call (one request). */
  readonly namesPerLookup: number;
  verifyAuth(): Promise<void>;
  /** Exact (normalized) name lookups in one request; names without a category map to null. */
  getCategoriesByName(names: string[]): Promise<Map<string, Category | null>>;
  getLiveStreams(categoryId: string, cursor?: string): Promise<{ streams: S[]; cursor?: string }>;
}
