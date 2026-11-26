import { ApiClient } from '@twurple/api';
import type { AppTokenAuthProvider } from '@twurple/auth';

export interface TwitchGame {
  id: string;
  name: string;
  igdbId: string | null;
}

/** Helix Get Games by category id, exact name or IGDB id (100 per request), for category readiness. */
export interface TwitchCatalog {
  byIds(ids: string[]): Promise<TwitchGame[]>;
  byNames(names: string[]): Promise<TwitchGame[]>;
  byIgdbIds(igdbIds: string[]): Promise<TwitchGame[]>;
}

export function createTwitchCatalog(authProvider: AppTokenAuthProvider): TwitchCatalog {
  const api = new ApiClient({ authProvider, logger: { minLevel: 'error' } });
  const plain = (games: { id: string; name: string; igdbId: string | null }[]) =>
    games.map((g) => ({ id: g.id, name: g.name, igdbId: g.igdbId || null }));
  return {
    byIds: async (ids) => plain(await api.games.getGamesByIds(ids)),
    byNames: async (names) => plain(await api.games.getGamesByNames(names)),
    byIgdbIds: async (ids) => plain(await api.games.getGamesByIgdbIds(ids)),
  };
}
