// YouTube Data API v3 with an API key (developers.google.com/youtube/v3, checked 2026-10-17):
// search.list has its own bucket — 100 calls/day, 1 per call; videos.list costs 1 unit of the
// 10,000/day shared by everything else (up to 50 ids per call). Quotas reset at midnight PT.
// Plus the public channel RSS feed (youtube.com/feeds/videos.xml), which costs no quota.
import { sleep as realSleep } from '@spotted/core/lib/sleep';

const API = 'https://www.googleapis.com/youtube/v3';
const FEED = 'https://www.youtube.com/feeds/videos.xml';
const REQUEST_TIMEOUT_MS = 15_000;
export const IDS_PER_VIDEOS_CALL = 50;

/** A video as stored: from videos.list, or from a channel feed. */
export interface YouTubeVideo {
  id: string;
  channelId: string;
  channelTitle: string;
  title: string;
  description: string;
  publishedAt: Date;
  thumbnailUrl: string | null;
  views: number | null;
  language: string | null;
  /** A live or upcoming broadcast rather than an upload. */
  live: boolean;
  /** The uploader's YouTube category ("20" = Gaming) and tags; null/empty from feeds. Used, not stored. */
  categoryId: string | null;
  tags: string[];
}

export interface YouTubeApi {
  /** search.list (type=video, order=date, maxResults=50): ids of videos published since `publishedAfter`. One search call. */
  searchVideos(query: string, publishedAfter: Date): Promise<string[]>;
  /** videos.list (snippet, statistics) for up to 50 ids — one unit. Ids it doesn't return are gone (deleted/private). */
  getVideos(ids: string[]): Promise<YouTubeVideo[]>;
}

/** A Google API error, with its `reason` (e.g. quotaExceeded, keyInvalid). Never carries the key. */
export class YouTubeApiError extends Error {
  override name = 'YouTubeApiError';
  constructor(
    readonly status: number,
    readonly reason: string | null,
    message: string,
  ) {
    super(message);
  }

  get quotaExceeded(): boolean {
    return this.status === 403 && (this.reason === 'quotaExceeded' || this.reason === 'dailyLimitExceeded');
  }
}

interface ApiVideo {
  id: string;
  snippet?: {
    publishedAt?: string;
    channelId?: string;
    channelTitle?: string;
    title?: string;
    description?: string;
    thumbnails?: Record<string, { url?: string }>;
    defaultAudioLanguage?: string;
    defaultLanguage?: string;
    liveBroadcastContent?: string;
    categoryId?: string;
    tags?: string[];
  };
  statistics?: { viewCount?: string };
}

export interface YouTubeApiOptions {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createYouTubeApi(options: YouTubeApiOptions): YouTubeApi {
  const doFetch = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? realSleep;

  async function get<T>(path: string, params: Record<string, string>, retried = false): Promise<T> {
    const url = new URL(`${API}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('key', options.apiKey);
    const res = await doFetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (res.ok) return (await res.json()) as T;
    // 5xx: one retry after a pause (Google's guidance is exponential backoff; one is enough here).
    if (res.status >= 500 && !retried) {
      await sleep(2_000);
      return get(path, params, true);
    }
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
    const reason = body?.error?.errors?.[0]?.reason ?? null;
    throw new YouTubeApiError(res.status, reason, `YouTube ${path} returned HTTP ${res.status}${reason ? ` (${reason})` : ''}`);
  }

  return {
    searchVideos: async (query, publishedAfter) => {
      const res = await get<{ items?: { id?: { videoId?: string } }[] }>('search', {
        part: 'snippet',
        type: 'video',
        order: 'date',
        maxResults: '50',
        q: query,
        publishedAfter: publishedAfter.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
      return (res.items ?? []).flatMap((i) => (i.id?.videoId ? [i.id.videoId] : []));
    },
    getVideos: async (ids) => {
      if (ids.length === 0) return [];
      if (ids.length > IDS_PER_VIDEOS_CALL) throw new Error(`videos.list takes at most ${IDS_PER_VIDEOS_CALL} ids`);
      const res = await get<{ items?: ApiVideo[] }>('videos', { part: 'snippet,statistics', id: ids.join(','), maxResults: '50' });
      return (res.items ?? []).flatMap((v) => {
        const s = v.snippet;
        if (!s?.channelId || !s.publishedAt) return [];
        const thumbs = s.thumbnails ?? {};
        const views = v.statistics?.viewCount;
        return [
          {
            id: v.id,
            channelId: s.channelId,
            channelTitle: s.channelTitle ?? '',
            title: s.title ?? '',
            description: s.description ?? '',
            publishedAt: new Date(s.publishedAt),
            thumbnailUrl: (thumbs.high ?? thumbs.medium ?? thumbs.default)?.url ?? null,
            views: views === undefined ? null : Number(views),
            language: s.defaultAudioLanguage ?? s.defaultLanguage ?? null,
            live: s.liveBroadcastContent === 'live' || s.liveBroadcastContent === 'upcoming',
            categoryId: s.categoryId ?? null,
            tags: s.tags ?? [],
          },
        ];
      });
    },
  };
}

/** The YouTube search query for a game: its name keywords and aliases as quoted phrases, OR-ed. */
export function searchQuery(phrases: readonly string[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const phrase of phrases) {
    const clean = phrase.replace(/["|]/g, ' ').replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    parts.push(`"${clean}"`);
  }
  return parts.slice(0, 10).join('|'); // keeps the query short; names come first
}

// ---------------------------------------------------------------------------------------------
// Channel RSS feeds: the 15 latest uploads, with full descriptions and view counts.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? _),
  );
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1];
const attr = (xml: string, name: string, attribute: string) =>
  xml.match(new RegExp(`<${name}\\s[^>]*${attribute}="([^"]*)"`))?.[1];

/** Parses a channel's Atom feed. Entries without a video id or date are skipped. */
export function parseFeed(xml: string): YouTubeVideo[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
  return entries.flatMap((entry) => {
    const id = tag(entry, 'yt:videoId');
    const channelId = tag(entry, 'yt:channelId');
    const published = tag(entry, 'published');
    if (!id || !channelId || !published || Number.isNaN(Date.parse(published))) return [];
    const author = tag(entry, 'author') ?? '';
    const views = attr(entry, 'media:statistics', 'views');
    const thumb = attr(entry, 'media:thumbnail', 'url');
    return [
      {
        id: decode(id.trim()),
        channelId: decode(channelId.trim()),
        channelTitle: decode(tag(author, 'name')?.trim() ?? ''),
        title: decode(tag(entry, 'title')?.trim() ?? ''),
        description: decode(tag(entry, 'media:description') ?? ''),
        publishedAt: new Date(published),
        thumbnailUrl: thumb ? decode(thumb) : null,
        views: views === undefined ? null : Number(views),
        language: null,
        live: false,
        categoryId: null,
        tags: [],
      },
    ];
  });
}

export type FeedReader = (channelId: string) => Promise<YouTubeVideo[]>;

export function createFeedReader(fetchFn: typeof fetch = globalThis.fetch): FeedReader {
  return async (channelId) => {
    const res = await fetchFn(`${FEED}?channel_id=${encodeURIComponent(channelId)}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (res.status === 404) return []; // channel gone or no public uploads
    if (!res.ok) throw new Error(`YouTube feed returned HTTP ${res.status}`);
    return parseFeed(await res.text());
  };
}

export const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const channelUrl = (id: string) => `https://www.youtube.com/channel/${id}`;
