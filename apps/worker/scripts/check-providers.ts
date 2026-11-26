// Proves provider credentials and API calls work, without touching the DB or Discord.
// Usage: pnpm check:providers                 → scans the example game's category (src/config/games.ts) + the fallback categories
//        pnpm check:providers "Just Chatting" → scans one page of that category as the fallback instead
import { errorMessage } from '@spotted/core/lib/errors';
import { logger } from '@spotted/core/lib/logger';
import { matchesGame } from '@spotted/core/matcher';
import type { ScanGame } from '@spotted/core/types';
import { loadEnv } from '../src/config/env.js';
import { GAME } from '../src/config/games.js';
import { createProviders } from '../src/providers/index.js';

const category = process.argv[2];
const env = loadEnv({
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/0/unused', // not used here
  ...process.env,
  ...(category && {
    TWITCH_FALLBACK_CATEGORIES: category,
    KICK_FALLBACK_CATEGORIES: category,
    FALLBACK_PAGE_CAP: '1',
  }),
});
const game: ScanGame = { id: 'check', name: GAME.name, alert: true, categoryId: null, resolveCategory: true };

for (const provider of createProviders(env, logger)) {
  try {
    await provider.init();
    const scan = await provider.scan([game]);
    const own = scan.own.get(game.id) ?? [];
    const matches = scan.fallback.filter((s) => matchesGame(s.title, GAME.keywords));
    logger.info(
      {
        provider: provider.platform,
        requests: scan.requests,
        gameCategory: scan.resolved.get(game.id) ?? 'none',
        gameCategoryStreams: own.map((s) => `${s.channelName}: ${s.title} (${s.channelUrl})`),
        fallbackStreams: scan.fallback.length,
        sample: scan.fallback.slice(0, 5).map((s) => `${s.channelName} [${s.categoryName}] ${s.title}`),
        titleMatches: matches.map((s) => `${s.channelName}: ${s.title} (${s.channelUrl})`),
      },
      'provider check OK',
    );
  } catch (err) {
    logger.error({ provider: provider.platform, err: errorMessage(err) }, 'provider check FAILED');
    process.exitCode = 1;
  }
}
