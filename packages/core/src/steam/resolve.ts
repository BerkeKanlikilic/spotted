// From what a developer pastes (a Steam store URL or an app id) to the game we track.
import { cleanGameName, deriveKeywords, isGenericKeyword } from '../matcher.js';
import { steamAppIds } from '../video-matcher.js';
import type { SteamStore } from './store.js';

/** The dashboard shows this one in the user's language; the message is for the CLI. */
export class SteamAppNotFoundError extends Error {
  override name = 'SteamAppNotFoundError';
}

export interface SteamGame {
  steamAppId: number;
  name: string;
  /** The store's header image (the wide capsule), if Steam has one. */
  headerImage: string | null;
  /** Set when the given app id was a demo and the full game is tracked instead. */
  note?: string;
}

/**
 * The app id in a Steam store / community URL (store.steampowered.com/app/<id>, s.team/a/<id>, …) or
 * a bare number; null when there is none.
 */
export function parseSteamAppRef(input: string): number | null {
  const text = input.trim();
  if (/^\d{1,10}$/.test(text)) return Number(text) > 0 ? Number(text) : null;
  const [first] = steamAppIds(text);
  return first ?? null;
}

/** The game behind a Steam app id. A demo's id resolves to its full game (streams use that name). */
export async function resolveSteamGame(steam: SteamStore, appId: number): Promise<SteamGame> {
  const app = await steam.appDetails(appId);
  if (!app) throw new SteamAppNotFoundError(`Steam has no app ${appId} (or it is hidden from the US store)`);
  if (app.type === 'demo' && app.fullGame) {
    return {
      steamAppId: app.fullGame.appId,
      name: cleanGameName(app.fullGame.name),
      headerImage: (await steam.appDetails(app.fullGame.appId))?.headerImage ?? null,
      note: `app ${appId} is the demo of "${app.fullGame.name}"; tracking the full game (${app.fullGame.appId})`,
    };
  }
  return { steamAppId: app.appId, name: cleanGameName(app.name), headerImage: app.headerImage };
}

export interface MatchSuggestions {
  keywords: string[];
  aliases: string[];
  /** Keywords that are a single common word: their matches always wait for moderation. */
  generic: string[];
}

/**
 * Starting keywords for a new game: its name variants (`deriveKeywords`). A name that is one common
 * word ("Peak") matches plenty of unrelated titles, so "<name> game" is suggested as an alias.
 */
export function suggestMatching(name: string): MatchSuggestions {
  const keywords = deriveKeywords(name);
  const generic = keywords.filter(isGenericKeyword);
  return { keywords, aliases: generic.map((k) => `${k} game`), generic };
}
