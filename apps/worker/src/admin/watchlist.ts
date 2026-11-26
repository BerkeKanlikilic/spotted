import { cleanGameName, deriveKeywords, normalize } from '@spotted/core/matcher';
import type { GameMode } from '@spotted/core/types';
import { parseSteamDate, type SteamStore } from '@spotted/core/steam/store';

/** Twitch's top-games list (Helix Get Top Games), one page of up to 100 per call. */
export interface TopGamesSource {
  getTopGames(cursor?: string): Promise<{ games: { id: string; name: string }[]; cursor?: string }>;
}

export interface WatchlistOptions {
  twitch: TopGamesSource;
  steam: Pick<SteamStore, 'search' | 'appDetails'>;
  /** Biggest categories skipped (top N by current viewers) to reach indie-sized ones. */
  skip: number;
  /** Max top-games pages (100 each) examined after the skipped ones. */
  pages: number;
  /** Only games released within this many months. */
  months: number;
  /** Steam app ids already tracked; never suggested again. */
  tracked: ReadonlySet<number>;
  now: Date;
  onProgress?: (done: number, total: number) => void;
}

export interface Suggestion {
  name: string; // Twitch category name (what the worker looks categories up by)
  steamAppId: number;
  twitchCategoryId: string;
  releaseDate: string; // YYYY-MM-DD
  genres: string[];
  matchConfidence: string;
  twitchRank: number;
}

export type RejectReason = 'no-steam-match' | 'not-a-game' | 'not-indie' | 'not-recent' | 'already-tracked';

export interface WatchlistResult {
  suggestions: Suggestion[];
  examined: number;
  rejected: Record<RejectReason, number>;
}

export const SUGGESTION_COLUMNS = [
  'name',
  'steamAppId',
  'twitchCategoryId',
  'releaseDate',
  'genres',
  'matchConfidence',
  'twitchRank',
] as const;

/**
 * Answer-key candidates: Twitch categories past the biggest ones whose Steam app is a
 * confident (normalized exact-name) match, genre Indie, released within `months`.
 */
export async function suggestWatchlist(options: WatchlistOptions): Promise<WatchlistResult> {
  const candidates = await topGames(options);
  const rejected: Record<RejectReason, number> = {
    'no-steam-match': 0,
    'not-a-game': 0,
    'not-indie': 0,
    'not-recent': 0,
    'already-tracked': 0,
  };
  const oldest = new Date(options.now);
  oldest.setUTCMonth(oldest.getUTCMonth() - options.months);

  const suggestions: Suggestion[] = [];
  for (const [i, candidate] of candidates.entries()) {
    options.onProgress?.(i, candidates.length);
    const wanted = normalize(candidate.name);
    const exact = (await options.steam.search(cleanGameName(candidate.name))).filter(
      (item) => normalize(item.name) === wanted,
    );
    const match = exact[0];
    if (!match) {
      rejected['no-steam-match']++;
      continue;
    }
    if (options.tracked.has(match.appId)) {
      rejected['already-tracked']++;
      continue;
    }
    const app = await options.steam.appDetails(match.appId);
    if (!app || app.type !== 'game') {
      rejected['not-a-game']++;
      continue;
    }
    if (!app.genres.includes('Indie')) {
      rejected['not-indie']++;
      continue;
    }
    const released = app.comingSoon ? null : parseSteamDate(app.releaseDate);
    if (!released || released < oldest || released > options.now) {
      rejected['not-recent']++;
      continue;
    }
    suggestions.push({
      name: candidate.name,
      steamAppId: match.appId,
      twitchCategoryId: candidate.id,
      releaseDate: released.toISOString().slice(0, 10),
      genres: app.genres,
      matchConfidence: exact.length === 1 ? 'exact' : `exact (${exact.length} same-name apps; first taken)`,
      twitchRank: candidate.rank,
    });
  }
  options.onProgress?.(candidates.length, candidates.length);
  return { suggestions, examined: candidates.length, rejected };
}

async function topGames(options: WatchlistOptions): Promise<{ id: string; name: string; rank: number }[]> {
  const result: { id: string; name: string; rank: number }[] = [];
  let cursor: string | undefined;
  let rank = 0;
  const maxPages = Math.ceil(options.skip / 100) + options.pages;
  for (let page = 0; page < maxPages; page++) {
    const { games, cursor: next } = await options.twitch.getTopGames(cursor);
    for (const game of games) {
      rank++;
      if (rank > options.skip && result.length < options.pages * 100) result.push({ ...game, rank });
    }
    cursor = next;
    if (!cursor || games.length === 0) break;
  }
  return result;
}

export interface ImportRow {
  line: number; // 1-based file line (header = 1), for error messages
  name: string;
  steamAppId: number;
  twitchCategoryId: string | null;
  keywords: string[]; // optional `keywords` column ("a; b"), else derived from the name
  mode: GameMode; // optional `mode` column, default observe
}

/**
 * Validates CSV records (header-keyed) from `watchlist:suggest`, possibly hand-edited. Optional
 * `keywords` ("a; b") and `mode` (alert | observe) columns let one file seed any game.
 */
export function parseSuggestionRows(records: Record<string, string>[]): { rows: ImportRow[]; errors: string[] } {
  const rows: ImportRow[] = [];
  const errors: string[] = [];
  for (const [i, record] of records.entries()) {
    const line = i + 2;
    const name = record.name?.trim() ?? '';
    const steamAppId = Number(record.steamAppId);
    if (!name || !Number.isInteger(steamAppId) || steamAppId <= 0) {
      errors.push(`line ${line}: needs a name and a numeric steamAppId`);
      continue;
    }
    const mode = record.mode?.trim() || 'observe';
    if (mode !== 'alert' && mode !== 'observe') {
      errors.push(`line ${line}: mode must be alert or observe`);
      continue;
    }
    const keywords = (record.keywords ?? '')
      .split(/[;|]/)
      .map((k) => k.trim())
      .filter(Boolean);
    rows.push({
      line,
      name,
      steamAppId,
      twitchCategoryId: record.twitchCategoryId?.trim() || null,
      keywords: keywords.length > 0 ? keywords : deriveKeywords(name),
      mode,
    });
  }
  return { rows, errors };
}

export function suggestionRow(s: Suggestion): string[] {
  return [s.name, String(s.steamAppId), s.twitchCategoryId, s.releaseDate, s.genres.join('; '), s.matchConfidence, String(s.twitchRank)];
}
