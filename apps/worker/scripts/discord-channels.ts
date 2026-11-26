// Lists the servers the bot is in and their text channels with ids, for `pnpm game channels`.
//   pnpm discord:channels
import '../src/config/load-env.js';
import { errorMessage } from '@spotted/core/lib/errors';
import { logger } from '@spotted/core/lib/logger';
import { DiscordBot } from '../src/notify/discord-bot.js';

try {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) throw new Error('DISCORD_BOT_TOKEN is not set (.env)');
  const guilds = await new DiscordBot(token, logger).listChannels();
  if (guilds.length === 0) console.log('The bot is in no server yet — invite it first (see README).');
  for (const { guild, channels } of guilds) {
    console.log(`${guild.name} (${guild.id})`);
    for (const channel of channels) console.log(`  #${channel.name.padEnd(24)} ${channel.id}`);
  }
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
}
