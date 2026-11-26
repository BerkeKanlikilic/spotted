// IGDB (api-docs.igdb.com): Twitch builds its categories from IGDB entries. Auth is the same
// Twitch app (Client-ID + app access token). Limit: 4 requests/s — readiness makes a handful a day.
const ENDPOINT = 'https://api.igdb.com/v4/external_games';
const STEAM_SOURCE = 1; // external_game_source "Steam" (the old `category` field is deprecated)
const REQUEST_TIMEOUT_MS = 15_000;

export interface IgdbGame {
  id: number;
  name: string;
  url: string;
}

export interface IgdbApi {
  /** The IGDB game linked to a Steam app id, or null if IGDB has none. */
  gameBySteamAppId(appId: number): Promise<IgdbGame | null>;
}

export interface IgdbOptions {
  clientId: string;
  /** App access token; `forceNew` after a 401. */
  token: (forceNew?: boolean) => Promise<string>;
  fetch?: typeof fetch;
}

interface ExternalGameRow {
  uid?: string;
  game?: { id?: number; name?: string; url?: string };
}

export function createIgdbApi(options: IgdbOptions): IgdbApi {
  const doFetch = options.fetch ?? globalThis.fetch;

  async function query(body: string, retried = false): Promise<ExternalGameRow[]> {
    const res = await doFetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Client-ID': options.clientId,
        Authorization: `Bearer ${await options.token(retried)}`,
        Accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401 && !retried) return query(body, true);
    if (!res.ok) throw new Error(`IGDB returned HTTP ${res.status}`);
    return (await res.json()) as ExternalGameRow[];
  }

  return {
    gameBySteamAppId: async (appId) => {
      if (!Number.isInteger(appId) || appId <= 0) throw new Error(`invalid Steam app id ${appId}`);
      const rows = await query(
        `fields uid,game.name,game.url; where external_game_source = ${STEAM_SOURCE} & uid = "${appId}"; limit 5;`,
      );
      const game = rows.find((row) => row.uid === String(appId) && row.game?.id !== undefined)?.game;
      return game?.id !== undefined ? { id: game.id, name: game.name ?? '', url: game.url ?? '' } : null;
    },
  };
}
