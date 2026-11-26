// YouTube source.
//   pnpm youtube status                    quota used today (Pacific day), games due, watched feeds
//   pnpm youtube watch <channelId|URL>     poll this channel's public RSS feed (no quota)
//   pnpm youtube unwatch <channelId>
//   pnpm youtube run [--ticks 5]           run the worker's YouTube step now (uses real quota)
//   pnpm youtube videos [--days 7]         YouTube coverage found, per game
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { logger } from '@spotted/core/lib/logger';
import { getEnv } from '../src/config/env.js';
import { createFeedReader, createYouTubeApi } from '../src/providers/youtube.js';
import { createYouTubeStore, getQuota, listYouTubeGames, setWatched } from '../src/storage/youtube.js';
import { quotaDay, quotaKey, searchIntervalHours } from '../src/youtube/quota.js';
import { YouTubeWatcher } from '../src/youtube/watcher.js';

const USAGE = `Usage:
  pnpm youtube status
  pnpm youtube watch <channelId | https://www.youtube.com/channel/UC…>
  pnpm youtube unwatch <channelId>
  pnpm youtube run [--ticks 5]
  pnpm youtube videos [--days 7]`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { ticks: { type: 'string', default: '5' }, days: { type: 'string', default: '7' } },
});
const [command, arg] = positionals;
const env = getEnv();
const db = createDb(env.DATABASE_URL, { maxConnections: 1 });
const channelIdOf = (s: string) => s.match(/(UC[\w-]{22})/)?.[1] ?? null;

try {
  switch (command) {
    case 'status': {
      const now = new Date();
      const used = await getQuota(db, quotaKey(now));
      const games = await listYouTubeGames(db);
      const due = games.filter((g) => {
        const hours = searchIntervalHours(g.searchIntervalHours, games.length, env.YOUTUBE_SEARCHES_PER_DAY);
        return !g.youtubeSearchedAt || now.getTime() - g.youtubeSearchedAt.getTime() >= hours * 3_600_000;
      });
      const watched = await db.creator.count({ where: { platform: 'youtube', rssWatched: true } });
      console.log(`Quota day ${quotaDay(now)} (Pacific): ${used.searches}/${env.YOUTUBE_SEARCHES_PER_DAY} searches, ${used.units}/${env.YOUTUBE_UNITS_PER_DAY} units`);
      console.log(`${games.length} games on YouTube, ${due.length} due for a search; ${watched} channel feeds watched`);
      console.log(env.YOUTUBE_API_KEY ? 'YOUTUBE_API_KEY is set.' : 'YOUTUBE_API_KEY is not set: the worker skips YouTube.');
      break;
    }
    case 'watch':
    case 'unwatch': {
      const channelId = arg && channelIdOf(arg);
      if (!channelId) throw new Error(`Give a channel id (UC…) or a /channel/UC… URL\n${USAGE}`);
      const entries = command === 'watch' ? await createFeedReader()(channelId) : [];
      await setWatched(db, channelId, entries[0]?.channelTitle ?? '', command === 'watch');
      console.log(
        command === 'watch'
          ? `Watching ${entries[0]?.channelTitle ?? channelId} (${entries.length} recent uploads in its feed).`
          : `Stopped watching ${channelId}.`,
      );
      break;
    }
    case 'run': {
      if (!env.YOUTUBE_API_KEY) throw new Error('YOUTUBE_API_KEY is not set (.env)');
      const watcher = new YouTubeWatcher({
        api: createYouTubeApi({ apiKey: env.YOUTUBE_API_KEY }),
        feed: createFeedReader(),
        store: createYouTubeStore(db),
        logger,
        budget: { searches: env.YOUTUBE_SEARCHES_PER_DAY, units: env.YOUTUBE_UNITS_PER_DAY },
        feedIntervalMs: env.YOUTUBE_FEED_MINUTES * 60 * 1000,
      });
      const ticks = Number(values.ticks);
      if (!(Number.isInteger(ticks) && ticks > 0)) throw new Error('--ticks must be a positive whole number');
      for (let i = 0; i < ticks; i++) console.log(JSON.stringify(await watcher.tick()));
      break;
    }
    case 'videos': {
      const since = new Date(Date.now() - Number(values.days) * 86_400_000);
      const items = await db.coverageItem.findMany({
        where: { platform: 'youtube', discoveredAt: { gte: since } },
        include: { game: { select: { name: true } } },
        orderBy: [{ game: { name: 'asc' } }, { publishedAt: 'desc' }],
      });
      for (const i of items) {
        console.log(`${i.game.name} | ${i.matchSource}${i.matchedKeyword ? ` "${i.matchedKeyword}"` : ''} | ${i.status} | ${i.creatorName} | ${i.title} | ${i.url}`);
      }
      console.log(`${items.length} YouTube items in the last ${values.days} days`);
      break;
    }
    default:
      console.log(USAGE);
      if (command) process.exitCode = 1;
  }
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
