import type { CoverageMatchSource } from './coverage.js';
import { gameMatcher, normalize, type MatchRules } from './matcher.js';

// Steam store / community links to an app: store.steampowered.com/app/<id>, …/agecheck/app/<id>,
// steamcommunity.com/app/<id>, and the s.team/a/<id> short link.
const STEAM_LINK = /(?:store\.steampowered\.com\/(?:agecheck\/)?app|steamcommunity\.com\/app|s\.team\/a)\/(\d+)/gi;

export function steamAppIds(text: string): Set<number> {
  return new Set([...text.matchAll(STEAM_LINK)].map((m) => Number(m[1])));
}

/** YouTube's "Gaming" video category id. */
const GAMING_CATEGORY = '20';

// Words that put a video in a gaming context (title, description or tags), several languages.
// YouTube search has no gaming scope (Twitch's "Games + Demos" does): without this, "next station
// is" matches train videos and "misery" matches songs — measured 2026-10-17: 40 → 7 and 48 → 2,
// while distinctive names kept 93–100% (real videos outside the Gaming category are the loss).
const GAMING_WORDS = [
  'game', 'games', 'gameplay', 'gaming', 'gamer', 'demo', 'playtest', 'steam', 'playthrough', 'walkthrough',
  'lets play', 'let s play', 'longplay', 'speedrun', 'indie game', 'roguelike', 'roguelite', 'early access',
  'first look', 'ps5', 'xbox', 'nintendo switch', 'jogo', 'juego', 'videojuego', 'spiel', 'oyun', 'jeu',
  'игра', 'прохождение', 'ゲーム', '実況', '游戏', '遊戲', '게임',
].map((w) => ` ${normalize(w)} `);

export interface VideoText {
  title: string;
  description: string;
  /** The uploader's YouTube category; null when unknown (feeds). */
  categoryId: string | null;
  tags: readonly string[];
}

/** A video prepared once and matched against every game. */
export interface PreparedVideo {
  title: string;
  description: string;
  steamIds: Set<number>;
  /** In the Gaming category, or gaming words in its title, description or tags. */
  gaming: boolean;
}

export function prepareVideo(video: VideoText): PreparedVideo {
  const title = normalize(video.title);
  const description = normalize(video.description);
  const context = ` ${title} ${description} ${normalize(video.tags.join(' '))} `;
  return {
    title,
    description,
    steamIds: steamAppIds(video.description),
    gaming: video.categoryId === GAMING_CATEGORY || GAMING_WORDS.some((w) => context.includes(w)),
  };
}

export interface VideoMatch {
  source: Extract<CoverageMatchSource, 'steam_link' | 'title' | 'alias' | 'description'>;
  keyword: string | null;
  needsModeration: boolean;
}

/**
 * How a video matches a game, strongest first: a link to the game's Steam page in the
 * description (`steam_link`, always counts), then the title (`title` / `alias`), then the
 * description (`description`). Text matches count only for videos in a gaming context
 * (`requireGaming: false` skips that, to pre-screen feed entries whose category isn't known yet).
 * Reject words veto a title or description match where they occur.
 */
export function videoMatcher(
  game: MatchRules & { steamAppId: number | null },
  options: { requireGaming?: boolean } = {},
): (video: PreparedVideo) => VideoMatch | null {
  const matches = gameMatcher(game);
  const requireGaming = options.requireGaming ?? true;
  return (video) => {
    if (game.steamAppId !== null && video.steamIds.has(game.steamAppId)) {
      return { source: 'steam_link', keyword: null, needsModeration: false };
    }
    if (requireGaming && !video.gaming) return null;
    const title = matches(video.title);
    if (title) return { source: title.source, keyword: title.keyword, needsModeration: title.needsModeration };
    const description = matches(video.description);
    if (description) return { source: 'description', keyword: description.keyword, needsModeration: description.needsModeration };
    return null;
  };
}
