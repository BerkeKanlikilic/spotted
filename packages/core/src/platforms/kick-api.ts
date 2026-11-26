import {
  client as KickClient,
  KickRateLimitError,
  KickUnauthorizedError,
  type Client,
  type LivestreamV2,
} from '@nekiro/kick-api';
import { sleep as realSleep } from '../lib/sleep.js';
import { normalize } from '../matcher.js';
import type { Category, CategoryApi } from './category.js';

// Kick's v2 livestreams endpoint lists streams *oldest first* (docs.kick.com/apis/livestreams),
// so small pages plus a page cap would never reach new streams in a busy category.
// Use the API maximum instead: one request usually covers the whole category.
const PAGE_SIZE = 1000;
const MAX_RETRY_AFTER_MS = 30_000;
// The v2 categories `name` filter is a prefix search; one name per request keeps exact matches from being
// crowded out of a page by longer names that share the prefix.
const NAMES_PER_LOOKUP = 1;

export type KickStream = Pick<
  LivestreamV2,
  'id' | 'broadcaster_user' | 'category' | 'channel' | 'language_code' | 'started_at' | 'thumbnail' | 'title' | 'viewer_count'
>;

export type KickApi = CategoryApi<KickStream>;

/**
 * @nekiro/kick-api-backed API (v2 endpoints; v1 is deprecated). The library caches the app
 * token but neither drops it on 401 nor retries 429, so this wrapper re-creates the client
 * (fresh token) and retries once on 401, and waits out a short `Retry-After` once on 429.
 */
export function createKickApi(
  clientId: string,
  clientSecret: string,
  sleep: (ms: number) => Promise<void> = realSleep,
): KickApi {
  let client: Client = new KickClient({ clientId, clientSecret });

  async function call<T>(fn: (c: Client) => Promise<T>, retried = false): Promise<T> {
    try {
      return await fn(client);
    } catch (err) {
      if (retried) throw err;
      if (err instanceof KickUnauthorizedError) {
        client = new KickClient({ clientId, clientSecret });
        return call(fn, true);
      }
      if (err instanceof KickRateLimitError) {
        const waitMs = (Number(err.retryAfter) || 1) * 1000;
        if (waitMs > MAX_RETRY_AFTER_MS) throw err;
        await sleep(waitMs);
        return call(fn, true);
      }
      throw err;
    }
  }

  const getCategoryByName = async (name: string): Promise<Category | null> => {
    const res = await call((c) => c.categories.getCategoriesV2({ name: [name], limit: 25 }));
    const wanted = normalize(name);
    const match = res.data.find((category) => normalize(category.name) === wanted);
    return match ? { id: String(match.id), name: match.name } : null;
  };

  return {
    namesPerLookup: NAMES_PER_LOOKUP,
    // Any authenticated call fetches the app token; a one-result category page is the cheapest.
    verifyAuth: async () => {
      await call((c) => c.categories.getCategoriesV2({ limit: 1 }));
    },
    getCategoriesByName: async (names) =>
      new Map(await Promise.all(names.map(async (name) => [name, await getCategoryByName(name)] as const))),
    getLiveStreams: async (categoryId, cursor) => {
      const res = await call((c) =>
        c.livestreams.getLivestreamsV2({
          category_id: [Number(categoryId)],
          limit: PAGE_SIZE,
          ...(cursor && { cursor }),
        }),
      );
      const next = res.pagination?.next_cursor;
      return { streams: res.data, ...(next && { cursor: next }) };
    },
  };
}
