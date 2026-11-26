import type { CoveragePolicy } from './coverage.js';

export type Platform = 'twitch' | 'kick'; // 'youtube' later

export type GameMode = 'alert' | 'observe';

export interface LiveStream {
  platform: Platform;
  streamId: string; // platform's stream/session id — the dedup key
  channelId: string; // platform's broadcaster id
  channelName: string; // display name
  channelUrl: string;
  title: string;
  categoryName: string | null;
  language: string | null;
  viewerCount: number;
  startedAt: Date;
  thumbnailUrl: string | null;
}

/** One workspace's matching rules for a game. */
export interface MatchingRules {
  keywords: string[];
  aliases: string[];
  rejectWords: string[];
}

/** One workspace tracking a game (an active WorkspaceGame row): its own rules and settings. */
export interface Tracker extends MatchingRules {
  id: string; // WorkspaceGame id
  workspaceId: string;
  mode: GameMode;
  /** Moderation settings for its coverage items (alert trackers only). */
  policy: CoveragePolicy;
}

/** A game the poller watches: one global Game row, polled once, with every workspace tracking it. */
export interface TrackedGame {
  id: string; // Game id
  name: string;
  /** Active trackers; never empty for a polled game. */
  trackers: Tracker[];
  /** Known own-category id per platform; missing = none found (yet). */
  categories: Partial<Record<Platform, string>>;
  /** Last time missing categories were looked up; null = never. */
  categoryCheckedAt: Date | null;
}

/** Any workspace gets alerts for this game (its categories are scanned first, YouTube searches it first). */
export const isAlertGame = (game: { trackers: readonly { mode: GameMode }[] }): boolean => game.trackers.some((t) => t.mode === 'alert');

/** Every tracker's name keywords and aliases, deduplicated (the YouTube search query, reports). */
export function unionRules(trackers: readonly MatchingRules[]): MatchingRules {
  const uniq = (lists: string[][]) => [...new Set(lists.flat())];
  return {
    keywords: uniq(trackers.map((t) => t.keywords)),
    aliases: uniq(trackers.map((t) => t.aliases)),
    rejectWords: uniq(trackers.map((t) => t.rejectWords)),
  };
}

/**
 * The phrases of a game's one shared YouTube search, best first: everyone's name keywords, then
 * everyone's aliases, taking turns between trackers (alert games first). The query is cut at 10
 * phrases, and one workspace's list must not push another's out of it.
 */
export function searchPhrases(trackers: readonly (MatchingRules & { mode: GameMode })[]): string[] {
  const ordered = [...trackers].sort((a, b) => Number(b.mode === 'alert') - Number(a.mode === 'alert'));
  const turns = (list: 'keywords' | 'aliases') => {
    const longest = Math.max(0, ...ordered.map((t) => t[list].length));
    return Array.from({ length: longest }, (_, i) => ordered.flatMap((t) => t[list].slice(i, i + 1))).flat();
  };
  return [...turns('keywords'), ...turns('aliases')];
}

/** One game as a provider sees it for one cycle. */
export interface ScanGame {
  id: string;
  name: string;
  alert: boolean; // alert games' categories are scanned first
  categoryId: string | null; // this platform's category, if known
  resolveCategory: boolean; // look the category up by name first (missing and due)
}

export interface ScanResult {
  /** Category lookups made this cycle: game id → category id, or null if the platform has none. */
  resolved: Map<string, string | null>;
  /** Streams in each game's own category, by game id. */
  own: Map<string, LiveStream[]>;
  /** Streams in the fallback categories, fetched once; core title-matches them against every game. */
  fallback: LiveStream[];
  /** API requests made this cycle. */
  requests: number;
}

export interface StreamProvider {
  readonly platform: Platform;
  init(): Promise<void>; // auth, resolve fallback categories
  /** One cycle's fetch for all games. Candidates only; matching happens in core. */
  scan(games: readonly ScanGame[]): Promise<ScanResult>;
}
