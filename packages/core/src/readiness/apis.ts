import { AppTokenAuthProvider } from '@twurple/auth';
import { createKickApi } from '../platforms/kick-api.js';
import { createTwitchCatalog } from '../platforms/twitch-catalog.js';
import type { Platform } from '../types.js';
import { createIgdbApi } from './igdb.js';
import type { ReadinessApis } from './readiness.js';

export interface ReadinessCredentials {
  TWITCH_CLIENT_ID?: string | undefined;
  TWITCH_CLIENT_SECRET?: string | undefined;
  KICK_CLIENT_ID?: string | undefined;
  KICK_CLIENT_SECRET?: string | undefined;
}

/** Twitch + IGDB (same Twitch app) and Kick, for whichever credentials are present. */
export function createReadinessApis(env: ReadinessCredentials, platforms: readonly Platform[] = ['twitch', 'kick']): ReadinessApis {
  const apis: ReadinessApis = {};
  const twitchId = env.TWITCH_CLIENT_ID?.trim();
  const twitchSecret = env.TWITCH_CLIENT_SECRET?.trim();
  if (twitchId && twitchSecret) {
    const auth = new AppTokenAuthProvider(twitchId, twitchSecret);
    if (platforms.includes('twitch')) apis.twitch = createTwitchCatalog(auth);
    apis.igdb = createIgdbApi({ clientId: twitchId, token: async (forceNew) => (await auth.getAppAccessToken(forceNew)).accessToken });
  }
  const kickId = env.KICK_CLIENT_ID?.trim();
  const kickSecret = env.KICK_CLIENT_SECRET?.trim();
  if (kickId && kickSecret && platforms.includes('kick')) apis.kick = createKickApi(kickId, kickSecret);
  return apis;
}
