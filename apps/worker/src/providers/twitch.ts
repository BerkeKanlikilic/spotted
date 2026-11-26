import { ApiClient, type HelixClip } from '@twurple/api';
import { AppTokenAuthProvider } from '@twurple/auth';
import { normalize } from '@spotted/core/matcher';
import type { LiveStream } from '@spotted/core/types';
import type { Category } from '@spotted/core/platforms/category';
import { createTwitchCatalog, type TwitchCatalog, type TwitchGame } from '@spotted/core/platforms/twitch-catalog';

export { createTwitchCatalog, type TwitchCatalog, type TwitchGame };
import type { CategoryApi } from '@spotted/core/platforms/category';
import { CategoryProvider, type CategoryProviderOptions } from './category-provider.js';

const PAGE_SIZE = 100; // Helix maximum for Get Streams
const NAMES_PER_LOOKUP = 100; // Helix Get Games accepts up to 100 names per request
const THUMBNAIL = { width: 640, height: 360 };

export interface TwitchStream {
  id: string;
  userId: string;
  userName: string; // login, used in the channel URL
  userDisplayName: string;
  gameName: string; // '' when the stream has no category
  title: string;
  viewers: number;
  startDate: Date;
  language: string;
  thumbnailUrl: string; // template with {width}x{height}
}

export type TwitchApi = CategoryApi<TwitchStream>;

/**
 * Twurple-backed API. Twurple refreshes the app token on expiry, retries once with a fresh
 * token on 401, retries 5xx with backoff, and waits out 429s until `Ratelimit-Reset`.
 */
export function createTwurpleApi(clientId: string, clientSecret: string): TwitchApi {
  const authProvider = new AppTokenAuthProvider(clientId, clientSecret);
  const api = new ApiClient({ authProvider, logger: { minLevel: 'error' } });
  return {
    namesPerLookup: NAMES_PER_LOOKUP,
    verifyAuth: async () => {
      await authProvider.getAppAccessToken();
    },
    // Helix matches names exactly; results are mapped back by normalized name.
    getCategoriesByName: async (names) => {
      const games = await api.games.getGamesByNames(names);
      const byName = new Map(games.map((g) => [normalize(g.name), { id: g.id, name: g.name }]));
      return new Map<string, Category | null>(names.map((name) => [name, byName.get(normalize(name)) ?? null]));
    },
    getLiveStreams: async (categoryId, after) => {
      const page = await api.streams.getStreams({
        game: categoryId,
        type: 'live',
        limit: PAGE_SIZE,
        ...(after && { after }),
      });
      return { streams: page.data, ...(page.cursor && { cursor: page.cursor }) };
    },
  };
}

/** Helix Get Top Games (categories by current viewers), for the watchlist admin script. */
export function createTwitchTopGames(clientId: string, clientSecret: string) {
  const api = new ApiClient({
    authProvider: new AppTokenAuthProvider(clientId, clientSecret),
    logger: { minLevel: 'error' },
  });
  return {
    getTopGames: async (after?: string) => {
      const page = await api.games.getTopGames({ limit: PAGE_SIZE, ...(after && { after }) });
      return {
        games: page.data.map((g) => ({ id: g.id, name: g.name })),
        ...(page.cursor && { cursor: page.cursor }),
      };
    },
  };
}

export interface TwitchClip {
  id: string;
  url: string;
  broadcasterId: string;
  broadcasterName: string;
  title: string;
  views: number;
  language: string | null;
  createdAt: Date;
  thumbnailUrl: string;
}

export interface ClipWindow {
  from: Date;
  to: Date;
}

export interface ClipPage {
  clips: TwitchClip[];
  cursor?: string;
}

/** Helix Get Clips (app token): by game or broadcaster, most-viewed first, about 1,000 per window. */
export interface TwitchClipApi {
  getClipsForGame(gameId: string, window: ClipWindow, cursor?: string): Promise<ClipPage>;
  getClipsForBroadcaster(broadcasterId: string, window: ClipWindow): Promise<ClipPage>;
}

const toClip = (c: HelixClip): TwitchClip => ({
  id: c.id,
  url: c.url,
  broadcasterId: c.broadcasterId,
  broadcasterName: c.broadcasterDisplayName,
  title: c.title,
  views: c.views,
  language: c.language && c.language !== 'other' ? c.language : null,
  createdAt: c.creationDate,
  thumbnailUrl: c.thumbnailUrl,
});

export function createTwitchClipApi(clientId: string, clientSecret: string): TwitchClipApi {
  const api = new ApiClient({ authProvider: new AppTokenAuthProvider(clientId, clientSecret), logger: { minLevel: 'error' } });
  const filter = ({ from, to }: ClipWindow, after?: string) => ({ startDate: from.toISOString(), endDate: to.toISOString(), limit: PAGE_SIZE, ...(after && { after }) });
  const page = ({ data, cursor }: { data: HelixClip[]; cursor?: string | undefined }): ClipPage => ({ clips: data.map(toClip), ...(cursor && { cursor }) });
  return {
    getClipsForGame: async (gameId, window, cursor) => page(await api.clips.getClipsForGame(gameId, filter(window, cursor))),
    getClipsForBroadcaster: async (broadcasterId, window) => page(await api.clips.getClipsForBroadcaster(broadcasterId, filter(window))),
  };
}

export class TwitchProvider extends CategoryProvider<TwitchStream> {
  constructor(options: CategoryProviderOptions<TwitchStream>) {
    super('twitch', options);
  }

  protected toLiveStream(stream: TwitchStream): LiveStream {
    return toLiveStream(stream);
  }
}

export function toLiveStream(s: TwitchStream): LiveStream {
  return {
    platform: 'twitch',
    streamId: s.id,
    channelId: s.userId,
    channelName: s.userDisplayName || s.userName,
    channelUrl: `https://www.twitch.tv/${s.userName}`,
    title: s.title,
    categoryName: s.gameName || null,
    language: s.language || null,
    viewerCount: s.viewers,
    startedAt: s.startDate,
    thumbnailUrl: s.thumbnailUrl
      ? s.thumbnailUrl.replace('{width}', String(THUMBNAIL.width)).replace('{height}', String(THUMBNAIL.height))
      : null,
  };
}
