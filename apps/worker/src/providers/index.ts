import type { Logger } from '@spotted/core/lib/logger';
import type { StreamProvider } from '@spotted/core/types';
import type { Env } from '../config/env.js';
import { createKickApi, KickProvider } from './kick.js';
import { createTwurpleApi, TwitchProvider } from './twitch.js';

// Requests per poll cycle. Twitch gives an app token 800 points/minute (1 point per call here,
// dev.twitch.tv/docs/api/guide#twitch-rate-limits); 300 stays under that even at the 30s minimum
// interval and leaves room for admin scripts sharing the client id. Kick publishes no limit
// (docs.kick.com, 2026-10-16), so its budget is a conservative self-imposed one.
export const REQUEST_BUDGET = { twitch: 300, kick: 100 } as const;

/**
 * Builds the enabled providers. A provider with missing credentials is disabled with a
 * warning (not a crash), so e.g. Twitch can run while Kick credentials are pending.
 */
export function createProviders(env: Env, logger: Logger): StreamProvider[] {
  const providers: StreamProvider[] = [];

  for (const platform of new Set(env.ENABLED_PROVIDERS)) {
    switch (platform) {
      case 'twitch':
        if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
          logger.warn('Twitch disabled: set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env');
          break;
        }
        providers.push(
          new TwitchProvider({
            api: createTwurpleApi(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET),
            fallbackCategories: env.TWITCH_FALLBACK_CATEGORIES,
            pageCap: env.FALLBACK_PAGE_CAP,
            requestBudget: REQUEST_BUDGET.twitch,
            logger,
          }),
        );
        break;
      case 'kick':
        if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) {
          logger.warn('Kick disabled: set KICK_CLIENT_ID and KICK_CLIENT_SECRET in .env');
          break;
        }
        providers.push(
          new KickProvider({
            api: createKickApi(env.KICK_CLIENT_ID, env.KICK_CLIENT_SECRET),
            fallbackCategories: env.KICK_FALLBACK_CATEGORIES,
            pageCap: env.FALLBACK_PAGE_CAP,
            requestBudget: REQUEST_BUDGET.kick,
            logger,
          }),
        );
        break;
    }
  }

  return providers;
}
