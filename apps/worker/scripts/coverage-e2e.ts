// End-to-end check of the Discord moderation flow with clearly labelled test streams, recorded
// through the worker's real path (sighting → coverage item → block rules → publisher). Run the
// worker (pnpm start, with DISCORD_BOT_TOKEN and the game's channels set) alongside.
// The first game with an alert tracker is used (--workspace picks the workspace).
//   pnpm coverage:e2e seed     4 title matches (→ #moderation) + 1 category match (→ #streams)
//   pnpm coverage:e2e recheck  a new stream from every blocked test channel; then every item's status
//   pnpm coverage:e2e clean    deletes everything the test created
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { listActiveGames } from '@spotted/core/storage/games';
import type { LiveStream, Tracker } from '@spotted/core/types';
import { loadDatabaseUrl } from '../src/config/env.js';
import type { SightingMatch } from '../src/core/poller.js';
import { createPollerStore } from '../src/storage/sightings.js';

const PREFIX = 'spotted-e2e';
const THUMBNAIL = 'https://static-cdn.jtvnw.net/ttv-boxart/2129220622_IGDB-285x380.jpg'; // the game's Twitch box art

const testStream = (n: string, extra: Partial<LiveStream> = {}): LiveStream => ({
  platform: 'twitch',
  streamId: `${PREFIX}-${n}-${Date.now()}`,
  channelId: `${PREFIX}-${n}`,
  channelName: `[TEST] e2e channel ${n}`,
  channelUrl: 'https://www.twitch.tv/directory/category/games-demos',
  title: `[TEST] playing Next Station is... — spotted e2e #${n}`,
  categoryName: 'Games + Demos',
  language: 'en',
  viewerCount: 3,
  startedAt: new Date(),
  thumbnailUrl: THUMBNAIL,
  ...extra,
});

const TITLE: SightingMatch = { source: 'title', titleMatches: true, keyword: 'next station is', needsModeration: false };
const CATEGORY: SightingMatch = { source: 'category', titleMatches: true, keyword: 'next station is', needsModeration: false };

const { positionals, values } = parseArgs({ allowPositionals: true, options: { workspace: { type: 'string' } } });
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  const command = positionals[0];
  const isTarget = (t: Tracker) => t.mode === 'alert' && (!values.workspace || t.workspaceId === values.workspace);
  const game = (await listActiveGames(db)).find((g) => g.trackers.some(isTarget));
  if (!game) throw new Error(`no active alert game${values.workspace ? ` in workspace ${values.workspace}` : ''}`);
  const trackers = game.trackers.filter(isTarget);
  const targets = (match: SightingMatch) => trackers.map((tracker) => ({ tracker, match }));
  const store = createPollerStore(db);

  switch (command) {
    case 'seed': {
      for (const n of ['1', '2', '3', '4']) await store.record(game, testStream(n), TITLE, targets(TITLE));
      const viewers = Math.max(10, ...trackers.map((t) => t.policy.minViewers));
      await store.record(game, testStream('cat', { viewerCount: viewers, categoryName: game.name }), CATEGORY, targets(CATEGORY));
      console.log('Recorded 4 title matches and 1 category match. On its next cycle the worker posts the 4 to the');
      console.log("moderation channel and the category match to the stream channel. Click a different button on");
      console.log('each of the 4, then: pnpm coverage:e2e recheck');
      break;
    }
    case 'recheck': {
      const rules = await db.blockRule.findMany({
        where: { workspaceId: { in: trackers.map((t) => t.workspaceId) }, channelId: { startsWith: PREFIX } },
      });
      for (const rule of rules) {
        const n = rule.channelId!.slice(PREFIX.length + 1);
        await store.record(game, testStream(n, { title: `[TEST] blocked channel streams again — e2e #${n}` }), TITLE, targets(TITLE));
      }
      const items = await db.coverageItem.findMany({
        where: { creator: { platformId: { startsWith: PREFIX } } },
        orderBy: { discoveredAt: 'asc' },
      });
      for (const i of items) {
        const posted = [i.moderationMessageId && 'queued', i.sharedAt && 'shared'].filter(Boolean).join('+') || 'not posted';
        console.log(`${i.status.padEnd(16)} ${(i.moderatedBy ?? '-').padEnd(34)} ${posted.padEnd(13)} ${i.title}`);
      }
      console.log(`${rules.length} blocked test channel(s) streamed again; their new items must say "blocked" and "not posted".`);
      break;
    }
    case 'clean': {
      const creators = await db.creator.findMany({ where: { platformId: { startsWith: PREFIX } }, select: { id: true } });
      const ids = creators.map((c) => c.id);
      const items = await db.coverageItem.deleteMany({ where: { creatorId: { in: ids } } });
      await db.sighting.deleteMany({ where: { creatorId: { in: ids } } });
      await db.creator.deleteMany({ where: { id: { in: ids } } });
      await db.blockRule.deleteMany({ where: { channelId: { startsWith: PREFIX } } });
      console.log(`Deleted ${items.count} test coverage items and their sightings, creators and block rules.`);
      break;
    }
    default:
      console.log('Usage: pnpm coverage:e2e seed | recheck | clean');
      if (command) process.exitCode = 1;
  }
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
