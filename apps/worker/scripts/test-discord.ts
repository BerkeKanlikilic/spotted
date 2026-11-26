// Sends one hardcoded test embed to DISCORD_WEBHOOK_URL.  Usage: pnpm test:discord
import { errorMessage } from '@spotted/core/lib/errors';
import { logger } from '@spotted/core/lib/logger';
import type { LiveStream } from '@spotted/core/types';
import { getEnv } from '../src/config/env.js';
import { DiscordNotifier } from '../src/notify/discord.js';

const stream: LiveStream = {
  platform: 'twitch',
  streamId: 'test-stream',
  channelId: 'test-channel',
  channelName: 'spotted test',
  channelUrl: 'https://www.twitch.tv/directory/category/games-demos',
  title: 'TEST — playing Next Station is... DEMO (ignore me)',
  categoryName: 'Games + Demos',
  language: 'en',
  viewerCount: 42,
  startedAt: new Date(),
  thumbnailUrl: null,
};

try {
  const env = getEnv();
  await new DiscordNotifier({ webhookUrl: env.DISCORD_WEBHOOK_URL }).notify(stream, {
    name: 'Next Station is...',
  });
  logger.info('Test embed posted to Discord');
} catch (err) {
  logger.error(errorMessage(err));
  process.exitCode = 1;
}
