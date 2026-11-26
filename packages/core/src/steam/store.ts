// Steam's store endpoints (store.steampowered.com/api/appdetails, /api/storesearch) are
// unofficial: admin/seeding scripts only, never the worker. The community-reported limit is
// ~200 requests per 5 minutes, so requests are spaced 1.6s apart and every answer is cached.
import { sleep as realSleep } from '../lib/sleep.js';

const BASE = 'https://store.steampowered.com/api';
const LOCALE = 'l=english&cc=us'; // English genre names + date format, US store visibility
const MIN_INTERVAL_MS = 1600; // just under 200 per 5 minutes, with a little margin
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

export interface SteamApp {
  appId: number;
  name: string;
  type: string; // 'game', 'demo', 'dlc', …
  genres: string[];
  comingSoon: boolean;
  releaseDate: string | null; // as Steam shows it, e.g. "16 Oct, 2026" or "Q4 2026"
  fullGame: { appId: number; name: string } | null; // set for demos
  /** The store's header image (newer apps use hashed paths, so it can't be guessed). */
  headerImage: string | null;
}

export interface SteamSearchItem {
  appId: number;
  name: string;
  type: string;
}

/** Persistent cache for Steam answers (storage/steam-cache.ts); faked in tests. */
export interface SteamCacheStore {
  get(key: string): Promise<{ data: unknown; fetchedAt: Date } | null>;
  set(key: string, data: unknown): Promise<void>;
}

export class SteamRateLimitError extends Error {
  override name = 'SteamRateLimitError';
  constructor() {
    super('Steam store rate limit hit (HTTP 429). Wait ~5 minutes and rerun; answers so far are cached.');
  }
}

export interface SteamStoreOptions {
  cache: SteamCacheStore;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  minIntervalMs?: number;
}

export class SteamStore {
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  /** Requests that actually went to Steam (cache misses). */
  requests = 0;

  constructor(private readonly options: SteamStoreOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? realSleep;
    this.now = options.now ?? Date.now;
  }

  /** Store details for an app; null when Steam doesn't know it (or hides it from the US store). */
  async appDetails(appId: number): Promise<SteamApp | null> {
    // v2: answers cached before the header image was kept are fetched again.
    return this.cached(`appdetails:v2:${appId}`, async () => {
      const body = (await this.get(`${BASE}/appdetails?appids=${appId}&${LOCALE}`)) as Record<string, RawAppDetails>;
      const entry = body[String(appId)];
      return entry?.success && entry.data ? toSteamApp(entry.data) : null;
    });
  }

  /** Steam's store search (top ~10 results), apps only. */
  async search(term: string): Promise<SteamSearchItem[]> {
    return this.cached(`storesearch:${term.toLowerCase()}`, async () => {
      const body = (await this.get(`${BASE}/storesearch/?term=${encodeURIComponent(term)}&${LOCALE}`)) as RawSearch;
      return (body.items ?? [])
        .filter((item) => item.type === 'app')
        .map((item) => ({ appId: item.id, name: item.name, type: item.type }));
    });
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    // Wrapped so "Steam has no such app" (null) is cached too.
    const hit = await this.options.cache.get(key);
    if (hit && this.now() - hit.fetchedAt.getTime() < CACHE_TTL_MS) return (hit.data as { value: T }).value;
    const value = await load();
    await this.options.cache.set(key, { value });
    return value;
  }

  private async get(url: string): Promise<unknown> {
    await this.sleep(this.lastRequestAt + (this.options.minIntervalMs ?? MIN_INTERVAL_MS) - this.now());
    this.requests++;
    try {
      const res = await this.fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (res.status === 429) throw new SteamRateLimitError();
      if (!res.ok) throw new Error(`Steam store returned HTTP ${res.status} for ${new URL(url).pathname}`);
      return await res.json();
    } finally {
      this.lastRequestAt = this.now();
    }
  }
}

interface RawAppDetails {
  success: boolean;
  data?: {
    type: string;
    name: string;
    steam_appid: number;
    genres?: { id: string; description: string }[];
    release_date?: { coming_soon: boolean; date: string };
    fullgame?: { appid: string | number; name: string };
    header_image?: string;
  };
}

interface RawSearch {
  items?: { type: string; name: string; id: number }[];
}

function toSteamApp(data: NonNullable<RawAppDetails['data']>): SteamApp {
  return {
    appId: data.steam_appid,
    name: data.name,
    type: data.type,
    genres: (data.genres ?? []).map((g) => g.description),
    comingSoon: data.release_date?.coming_soon ?? false,
    releaseDate: data.release_date?.date || null,
    fullGame: data.fullgame ? { appId: Number(data.fullgame.appid), name: data.fullgame.name } : null,
    headerImage: data.header_image || null,
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Parses Steam's English release dates ("16 Oct, 2026", "Oct 16, 2026", "October 2026") to UTC.
 * Vague dates ("Q4 2026", "Coming soon", "2026") return null.
 */
export function parseSteamDate(text: string | null): Date | null {
  if (!text) return null;
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  const s = text.trim();
  let m = /^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (m && month(m[2]!) >= 0) return new Date(Date.UTC(Number(m[3]), month(m[2]!), Number(m[1])));
  m = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && month(m[1]!) >= 0) return new Date(Date.UTC(Number(m[3]), month(m[1]!), Number(m[2])));
  m = /^([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (m && month(m[1]!) >= 0) return new Date(Date.UTC(Number(m[2]), month(m[1]!), 1));
  return null;
}
