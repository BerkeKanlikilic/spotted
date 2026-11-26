import { getDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { logger } from '@spotted/core/lib/logger';
import { sleep } from '@spotted/core/lib/sleep';
import { listActiveGames } from '@spotted/core/storage/games';
import { isAlertGame } from '@spotted/core/types';
import { ConfigError, getEnv } from './config/env.js';
import { ClipWatcher } from './clips/watcher.js';
import { Poller, type CategoryNotice } from './core/poller.js';
import { startPollLoop } from './core/schedule.js';
import { handleModerationClick } from './coverage/moderation.js';
import { CoveragePublisher } from './coverage/publisher.js';
import { textMessage } from '@spotted/core/discord/messages';
import { DiscordNotifier } from './notify/discord.js';
import { DiscordBot } from './notify/discord-bot.js';
import { Heartbeat } from './notify/heartbeat.js';
import { createProviders, REQUEST_BUDGET } from './providers/index.js';
import { createTwitchClipApi } from './providers/twitch.js';
import { createFeedReader, createYouTubeApi } from './providers/youtube.js';
import { ReadinessMonitor } from './readiness/monitor.js';
import { categoryNoticeText, createReadinessApis } from './readiness/setup.js';
import { createClipStore } from './storage/clips.js';
import { createCoverageStore } from './storage/coverage-store.js';
import { createReadinessStore } from './storage/readiness.js';
import { createHeartbeatStore } from './storage/heartbeat.js';
import { createPollerStore } from './storage/sightings.js';
import { createYouTubeStore } from './storage/youtube.js';
import { YouTubeWatcher } from './youtube/watcher.js';

const MAX_JITTER_MS = 5_000;
const GATEWAY_RETRY_MS = 60_000;

async function main(): Promise<void> {
  const env = getEnv();
  const db = getDb(env.DATABASE_URL, {
    onPoolError: (err) => logger.warn({ err: errorMessage(err) }, 'idle database connection failed'),
  });
  const games = await listActiveGames(db);

  const providers = createProviders(env, logger);
  if (providers.length === 0) {
    logger.error('No providers enabled — add Twitch and/or Kick credentials to .env (see .env.example)');
    await db.$disconnect();
    process.exitCode = 1;
    return;
  }

  const discord = new DiscordNotifier({ webhookUrl: env.DISCORD_WEBHOOK_URL }); // ops channel
  const bot = env.DISCORD_BOT_TOKEN ? new DiscordBot(env.DISCORD_BOT_TOKEN, logger) : null;
  const coverageStore = createCoverageStore(db);
  const publisher = bot ? new CoveragePublisher({ store: coverageStore, channel: bot, logger }) : null;
  if (!bot) logger.warn('DISCORD_BOT_TOKEN not set: coverage is recorded but not posted to Discord');
  for (const tracker of await db.workspaceGame.findMany({ where: { mode: 'alert', isActive: true }, include: { game: true } })) {
    const where = { game: tracker.game.name, workspace: tracker.workspaceId };
    if (!tracker.moderationChannelId) logger.warn(where, 'no moderation channel: title matches wait in the queue (pnpm game channels)');
    if (!tracker.streamChannelId && !tracker.fallbackChannelId) logger.warn(where, 'no share channel for streams (pnpm game channels)');
  }

  // Every workspace getting alerts for the game gets one message when a category appears — in its
  // channel through the bot, else via the ops webhook. Observe games are only logged.
  const onCategoryAppeared = async (notice: CategoryNotice) => {
    if (notice.game.mode !== 'alert') return;
    const trackers = await db.workspaceGame.findMany({
      where: { gameId: notice.game.id, mode: 'alert', isActive: true },
      select: { fallbackChannelId: true, moderationChannelId: true, workspace: { select: { language: true } } },
    });
    for (const tracker of trackers) {
      const channelId = tracker.fallbackChannelId ?? tracker.moderationChannelId;
      if (bot && channelId) await bot.send(channelId, textMessage(categoryNoticeText(notice, tracker.workspace.language)));
      else await discord.sendText(categoryNoticeText(notice)); // the ops webhook stays English
    }
  };
  const poller = new Poller({ providers, store: createPollerStore(db), logger, onCategoryAppeared });
  const platforms = providers.map((p) => p.platform);
  const readiness = new ReadinessMonitor({
    store: createReadinessStore(db),
    apis: createReadinessApis(env, platforms),
    platforms,
    onCategoryAppeared,
    logger,
  });
  const youtube = env.YOUTUBE_API_KEY
    ? new YouTubeWatcher({
        api: createYouTubeApi({ apiKey: env.YOUTUBE_API_KEY }),
        feed: createFeedReader(),
        store: createYouTubeStore(db),
        logger,
        budget: { searches: env.YOUTUBE_SEARCHES_PER_DAY, units: env.YOUTUBE_UNITS_PER_DAY },
        feedIntervalMs: env.YOUTUBE_FEED_MINUTES * 60 * 1000,
      })
    : null;
  if (!youtube) logger.warn('YouTube disabled: set YOUTUBE_API_KEY in .env');
  const clips =
    env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET
      ? new ClipWatcher({
          api: createTwitchClipApi(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET),
          store: createClipStore(db),
          logger,
          intervalMs: env.CLIP_INTERVAL_HOURS * 60 * 60 * 1000,
        })
      : null;
  const heartbeat = new Heartbeat({
    store: createHeartbeatStore(db, {
      youtube: env.YOUTUBE_API_KEY ? { searches: env.YOUTUBE_SEARCHES_PER_DAY, units: env.YOUTUBE_UNITS_PER_DAY } : null,
    }),
    send: (content) => discord.sendText(content),
    intervalMs: env.HEARTBEAT_HOURS * 60 * 60 * 1000,
    logger,
  });

  logger.info(
    {
      games: games.length,
      alertGames: games.filter(isAlertGame).map((g) => g.name),
      providers: [...providers.map((p) => p.platform), ...(youtube ? ['youtube'] : [])],
      intervalSeconds: env.POLL_INTERVAL_SECONDS,
      fallbackPageCap: env.FALLBACK_PAGE_CAP,
      heartbeatHours: env.HEARTBEAT_HOURS,
    },
    'spotted starting',
  );

  const loop = startPollLoop({
    intervalMs: env.POLL_INTERVAL_SECONDS * 1000,
    maxJitterMs: MAX_JITTER_MS,
    logger,
    run: async () => {
      const started = Date.now();
      const summary = await poller.runCycle();
      const videos = youtube ? await youtube.tick() : null;
      // Clips share the cycle's Twitch budget and only get what the streams left over.
      const spare = Math.min(env.CLIP_REQUESTS_PER_CYCLE, REQUEST_BUDGET.twitch - (summary.requests.twitch ?? 0));
      const clipTick = clips ? await clips.tick(spare) : null;
      const published = publisher ? await publisher.run() : null;
      logger.info({ ...summary, ...(videos && { youtube: videos }), ...(clipTick && { clips: clipTick }), ...(published && { published }), ms: Date.now() - started }, 'cycle done');
      await heartbeat.tick();
      await readiness.tick();
    },
  });

  // Button clicks arrive over the Gateway. A failed first connect is retried in the background;
  // after that @discordjs/ws reconnects by itself.
  let stopping = false;
  if (bot && publisher) {
    const onClick = (ctx: Parameters<typeof handleModerationClick>[0]) =>
      handleModerationClick(ctx, { store: coverageStore, publisher, channel: bot, logger });
    void (async () => {
      while (!stopping) {
        try {
          await bot.listen(onClick);
          return;
        } catch (err) {
          logger.error({ err: errorMessage(err) }, 'Discord gateway connect failed; retrying in a minute');
          await bot.stop().catch(() => undefined);
          await sleep(GATEWAY_RETRY_MS);
        }
      }
    })();
  }

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      logger.warn({ signal }, 'forced exit');
      process.exit(1);
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutting down after the current cycle (signal again to force)');
    stopping = true;
    await bot?.stop().catch(() => undefined); // stop taking clicks first: the next deploy answers them
    await loop.stop();
    await db.$disconnect();
    logger.info('stopped cleanly');
    process.exit(0);
  };
  process.on('SIGINT', (signal) => void shutdown(signal));
  process.on('SIGTERM', (signal) => void shutdown(signal));
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) logger.error(err.message);
  else logger.fatal({ err: errorMessage(err) }, 'startup failed');
  process.exitCode = 1;
});
