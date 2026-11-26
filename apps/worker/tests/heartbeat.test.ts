import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { logger } from '@spotted/core/lib/logger';
import { markShared } from '@spotted/core/storage/coverage';
import { addGame, listActiveGames } from '@spotted/core/storage/games';
import { buildHeartbeat, Heartbeat } from '../src/notify/heartbeat.js';
import { createHeartbeatStore } from '../src/storage/heartbeat.js';
import { createPollerStore, recordSighting } from '../src/storage/sightings.js';

const t = useTestDb();
const HOUR = 60 * 60 * 1000;

function heartbeat(clock: { now: Date }, sent: string[], failing = { value: false }) {
  return new Heartbeat({
    store: createHeartbeatStore(t.db),
    send: async (content) => {
      if (failing.value) throw new Error('Discord webhook unreachable: ECONNRESET');
      sent.push(content);
    },
    logger,
    intervalMs: 24 * HOUR,
    now: () => clock.now,
  });
}

describe('Heartbeat', () => {
  it('sends right away, then once per 24h, also across restarts', async () => {
    const clock = { now: new Date('2026-10-16T12:00:00Z') };
    const sent: string[] = [];
    await heartbeat(clock, sent).tick();
    expect(sent).toHaveLength(1);

    clock.now = new Date('2026-10-17T11:59:00Z');
    const afterRestart = heartbeat(clock, sent);
    await afterRestart.tick();
    expect(sent).toHaveLength(1);

    clock.now = new Date('2026-10-17T12:00:00Z');
    await afterRestart.tick();
    expect(sent).toHaveLength(2);
  });

  it('after a failed send, waits an hour instead of retrying every cycle', async () => {
    const clock = { now: new Date('2026-10-16T12:00:00Z') };
    const sent: string[] = [];
    const failing = { value: true };
    const hb = heartbeat(clock, sent, failing);
    await hb.tick();
    failing.value = false;
    clock.now = new Date('2026-10-16T12:30:00Z');
    await hb.tick();
    expect(sent).toEqual([]);
    clock.now = new Date('2026-10-16T13:00:00Z');
    await hb.tick();
    expect(sent).toHaveLength(1);
  });

  it('reports games, last-24h volume, new creators, alerts and recall to date', async () => {
    const game = await addGame(t.db, { steamAppId: 1, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }, 'default');
    const peak = await addGame(t.db, { steamAppId: 2, name: 'PEAK', keywords: ['peak'], mode: 'observe' }, 'research');
    const s = (id: string, platform: 'twitch' | 'kick' = 'twitch') => ({
      platform,
      streamId: id,
      channelId: `c-${id}`,
      channelName: id,
      channelUrl: `https://x/${id}`,
      title: id,
      categoryName: null,
      language: null,
      viewerCount: 1,
      startedAt: new Date(),
      thumbnailUrl: null,
    });
    const recent = new Date();
    const alert = (await listActiveGames(t.db)).find((g) => g.id === game.gameId)!;
    const match = { source: 'title', titleMatches: true, keyword: 'next station is', needsModeration: false } as const;
    await createPollerStore(t.db).record(alert, s('a'), match, [{ tracker: alert.trackers[0]!, match }]);
    const item = await t.db.coverageItem.findFirstOrThrow();
    await markShared(t.db, item.id, 'chan', 'msg', recent);
    await recordSighting(t.db, peak.gameId, s('b'), { source: 'category', titleMatches: true }, recent);
    await recordSighting(t.db, peak.gameId, s('c', 'kick'), { source: 'category', titleMatches: false }, recent);
    await recordSighting(t.db, peak.gameId, s('old'), { source: 'category', titleMatches: false }, new Date('2026-01-01T00:00:00Z'));

    const stats = await createHeartbeatStore(t.db).stats(new Date(Date.now() - 24 * HOUR));
    expect(stats).toEqual({
      alertGames: 1,
      observeGames: 1,
      sightingsByPlatform: { twitch: 2, kick: 1 },
      newCreators: 4, // creators are new to the database, whatever the sighting's date
      alertsSent: 1,
      recall: { caught: 1, total: 3 },
      newItemsByPlatform: { twitch: 1 },
      pendingModeration: 1,
      clipsFound: 0,
      users: 0,
      activeWorkspaces: 1,
      youtube: null,
    });
    const withYouTube = createHeartbeatStore(t.db, { youtube: { searches: 90, units: 9000 }, now: () => new Date('2026-10-17T12:00:00Z') });
    await t.db.apiQuota.create({ data: { id: 'youtube:2026-10-17', searches: 40, units: 61 } });
    expect((await withYouTube.stats(new Date(0))).youtube).toEqual({ searches: 40, units: 61, budget: { searches: 90, units: 9000 } });
  });

  it('does nothing when disabled', async () => {
    const sent: string[] = [];
    await new Heartbeat({
      store: createHeartbeatStore(t.db),
      send: async (c) => void sent.push(c),
      logger,
      intervalMs: 0,
    }).tick();
    expect(sent).toEqual([]);
  });
});

describe('buildHeartbeat', () => {
  it('is short and readable', () => {
    expect(
      buildHeartbeat(
        {
          alertGames: 1,
          observeGames: 41,
          sightingsByPlatform: { twitch: 1290, kick: 22 },
          newCreators: 180,
          alertsSent: 0,
          recall: { caught: 480, total: 1020 },
          newItemsByPlatform: { youtube: 5, twitch: 2 },
          pendingModeration: 3,
          clipsFound: 4,
          users: 12,
          activeWorkspaces: 9,
          youtube: { searches: 51, units: 60, budget: { searches: 90, units: 9000 } },
        },
        new Date('2026-10-17T10:00:00Z'),
      ),
    ).toBe(
      [
        '💓 Spotted is alive — 2026-10-17 10:00 UTC',
        'Tracking 42 games (1 alert, 41 observe).',
        'Users: 12 signed up, 9 active workspaces.',
        'Last 24 h: 1,312 sightings (kick 22, twitch 1,290), 180 new creators, 0 alerts sent.',
        'Title-match recall to date: 47% (480 of 1,020 category streams).',
        'Coverage (24 h): 7 new items (twitch 2, youtube 5); 3 waiting for moderation.',
        'Twitch clips (24 h): 4 found.',
        'YouTube today (Pacific): 51/90 searches, 60/9,000 units.',
      ].join('\n'),
    );
  });
});
