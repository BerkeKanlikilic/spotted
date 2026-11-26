import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { logger } from '@spotted/core/lib/logger';
import { moderate } from '@spotted/core/storage/coverage';
import { addGame } from '@spotted/core/storage/games';
import { prepareVideo, steamAppIds, videoMatcher } from '@spotted/core/video-matcher';
import { CoveragePublisher, type CoverageChannel } from '../src/coverage/publisher.js';
import type { OutgoingMessage } from '@spotted/core/discord/messages';
import { createYouTubeApi, parseFeed, searchQuery, YouTubeApiError, type YouTubeVideo } from '../src/providers/youtube.js';
import { createCoverageStore } from '../src/storage/coverage-store.js';
import { createYouTubeStore, getQuota, REMOVED, setWatched } from '../src/storage/youtube.js';
import { quotaDay, quotaKey, searchIntervalHours } from '../src/youtube/quota.js';
import { YouTubeWatcher } from '../src/youtube/watcher.js';

describe('quota day', () => {
  it('is the Pacific Time date, across daylight saving', () => {
    expect(quotaDay(new Date('2026-10-17T06:59:59Z'))).toBe('2026-10-16'); // PDT, UTC-7
    expect(quotaDay(new Date('2026-10-17T07:00:00Z'))).toBe('2026-10-17');
    expect(quotaDay(new Date('2026-12-01T07:59:59Z'))).toBe('2026-11-30'); // PST, UTC-8
    expect(quotaDay(new Date('2026-12-01T08:00:00Z'))).toBe('2026-12-01');
    expect(quotaKey(new Date('2026-12-01T08:00:00Z'))).toBe('youtube:2026-12-01');
  });

  it('stretches the search interval when games outnumber daily searches', () => {
    expect(searchIntervalHours(24, 51, 90)).toBe(24);
    expect(searchIntervalHours(24, 180, 90)).toBe(48);
    expect(searchIntervalHours(24, 5, 0)).toBe(Infinity);
  });
});

describe('YouTube client', () => {
  it('builds one OR query of quoted names and aliases', () => {
    expect(searchQuery(['Next Station is...', 'next station is...', 'NSI "demo"', 'a|b'])).toBe('"Next Station is..."|"NSI demo"|"a b"');
  });

  it('searches videos by date since a time, then reads snippets and statistics', async () => {
    const urls: URL[] = [];
    const api = createYouTubeApi({
      apiKey: 'SECRET-KEY',
      fetch: async (input) => {
        const url = new URL(String(input));
        urls.push(url);
        const body = url.pathname.endsWith('/search')
          ? { items: [{ id: { videoId: 'v1' } }, { id: { videoId: 'v2' } }, { id: {} }] }
          : {
              items: [
                {
                  id: 'v1',
                  snippet: {
                    publishedAt: '2026-10-16T12:00:00Z',
                    channelId: 'UCx',
                    channelTitle: 'Chan',
                    title: 'T',
                    description: 'D',
                    thumbnails: { default: { url: 'd.jpg' }, high: { url: 'h.jpg' } },
                    defaultAudioLanguage: 'en',
                    liveBroadcastContent: 'none',
                  },
                  statistics: { viewCount: '1234' },
                },
              ],
            };
        return new Response(JSON.stringify(body), { status: 200 });
      },
    });
    expect(await api.searchVideos('"Next Station is..."', new Date('2026-10-10T00:00:00.123Z'))).toEqual(['v1', 'v2']);
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({
      part: 'snippet',
      type: 'video',
      order: 'date',
      maxResults: '50',
      q: '"Next Station is..."',
      publishedAfter: '2026-10-10T00:00:00Z',
      key: 'SECRET-KEY',
    });
    expect(await api.getVideos(['v1', 'v2'])).toEqual([
      {
        id: 'v1',
        channelId: 'UCx',
        channelTitle: 'Chan',
        title: 'T',
        description: 'D',
        publishedAt: new Date('2026-10-16T12:00:00Z'),
        thumbnailUrl: 'h.jpg',
        views: 1234,
        language: 'en',
        live: false,
        categoryId: null,
        tags: [],
      },
    ]);
  });

  it('reports quota errors by reason, without the key', async () => {
    const api = createYouTubeApi({
      apiKey: 'SECRET-KEY',
      fetch: async () => new Response(JSON.stringify({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 }),
    });
    const err = await api.searchVideos('x', new Date()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YouTubeApiError);
    expect((err as YouTubeApiError).quotaExceeded).toBe(true);
    expect((err as Error).message).not.toContain('SECRET');
  });

  it('parses a channel feed, entities included', () => {
    const xml = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
      <title>Channel</title>
      <entry>
        <id>yt:video:abc</id><yt:videoId>abc</yt:videoId><yt:channelId>UCchan</yt:channelId>
        <title>Next Station is... &amp; friends &#39;demo&#39;</title>
        <author><name>Big &amp; Small</name><uri>https://www.youtube.com/channel/UCchan</uri></author>
        <published>2026-10-16T21:00:00+00:00</published>
        <media:group>
          <media:title>ignored</media:title>
          <media:thumbnail url="https://i1.ytimg.com/vi/abc/hqdefault.jpg" width="480" height="360"/>
          <media:description>Wishlist: https://store.steampowered.com/app/4915690/ &lt;3</media:description>
          <media:community><media:statistics views="1530"/></media:community>
        </media:group>
      </entry>
      <entry><yt:videoId>no-date</yt:videoId></entry>
    </feed>`;
    expect(parseFeed(xml)).toEqual([
      {
        id: 'abc',
        channelId: 'UCchan',
        channelTitle: 'Big & Small',
        title: "Next Station is... & friends 'demo'",
        description: 'Wishlist: https://store.steampowered.com/app/4915690/ <3',
        publishedAt: new Date('2026-10-16T21:00:00Z'),
        thumbnailUrl: 'https://i1.ytimg.com/vi/abc/hqdefault.jpg',
        views: 1530,
        language: null,
        live: false,
        categoryId: null,
        tags: [],
      },
    ]);
  });
});

describe('video matching', () => {
  const nsi = videoMatcher({ keywords: ['Next Station is'], aliases: ['nsi demo'], rejectWords: ['tokyo metro'], steamAppId: 4915690 });
  const m = (title: string, description = '', categoryId: string | null = '20') =>
    nsi(prepareVideo({ title, description, categoryId, tags: [] }));

  it('finds Steam links in all their forms', () => {
    expect(steamAppIds('store.steampowered.com/app/1/ https://store.steampowered.com/agecheck/app/2 s.team/a/3 steamcommunity.com/app/4')).toEqual(
      new Set([1, 2, 3, 4]),
    );
  });

  it('ranks Steam link > title > alias > description, and lets reject words veto text matches only', () => {
    expect(m('cozy game', 'get it: https://store.steampowered.com/app/4915690/Next_Station_is/')).toEqual({ source: 'steam_link', keyword: null, needsModeration: false });
    expect(m('Next Station is... gameplay', 'https://store.steampowered.com/app/999')).toMatchObject({ source: 'title' });
    expect(m('NSI demo first look')).toMatchObject({ source: 'alias', keyword: 'nsi demo' });
    expect(m('creepy train game', 'Today: Next Station is, a horror demo')).toMatchObject({ source: 'description' });
    expect(m('Next Station is tokyo metro edition')).toBeNull();
    expect(m('tokyo metro ride', 'https://s.team/a/4915690')).toMatchObject({ source: 'steam_link' });
    expect(m('unrelated', 'nothing here')).toBeNull();
  });

  it('counts text matches only in a gaming context; a Steam link always counts', () => {
    expect(m('The next station is Westminster!', 'London travel vlog', '19')).toBeNull(); // Travel & Events
    expect(m('Next Station is... part 2', 'my lets play series', '22')).toMatchObject({ source: 'title' }); // gaming words
    expect(prepareVideo({ title: 'Next Station is', description: '', categoryId: null, tags: ['indie game'] }).gaming).toBe(true);
    expect(m('cozy vlog', 'https://store.steampowered.com/app/4915690/', '22')).toMatchObject({ source: 'steam_link' });
    const loose = videoMatcher({ keywords: ['Next Station is'], steamAppId: null }, { requireGaming: false });
    expect(loose(prepareVideo({ title: 'Next Station is Haarlem', description: '', categoryId: null, tags: [] }))).toMatchObject({ source: 'title' });
  });
});

// ---------------------------------------------------------------------------------------------

const t = useTestDb();
let clock: Date;
let nsiId: string;
let peakId: string;

beforeEach(async () => {
  clock = new Date('2026-10-17T12:00:00Z');
  const nsi = await addGame(t.db, { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }, 'default');
  nsiId = nsi.gameId;
  await t.db.workspaceGame.update({ where: { id: nsi.id }, data: { moderationChannelId: 'mod', videoChannelId: 'yt' } });
  ({ gameId: peakId } = await addGame(t.db, { steamAppId: 3527290, name: 'PEAK', keywords: ['peak'], mode: 'observe' }, 'research'));
});

const video = (id: string, overrides: Partial<YouTubeVideo> = {}): YouTubeVideo => ({
  id,
  channelId: `UC-${id}`,
  channelTitle: `Channel ${id}`,
  title: `video ${id}`,
  description: '',
  publishedAt: new Date('2026-10-16T12:00:00Z'),
  thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  views: 100,
  language: 'en',
  live: false,
  categoryId: '20',
  tags: [],
  ...overrides,
});

/** Fake YouTube: `results` per query fragment, a video catalogue, feeds per channel. */
function fakeYouTube() {
  const state = {
    catalogue: new Map<string, YouTubeVideo>(),
    results: [] as { match: string; ids: string[] }[],
    feeds: new Map<string, YouTubeVideo[]>(),
    searches: [] as { query: string; since: Date }[],
    videoCalls: [] as string[][],
    error: null as Error | null,
  };
  const watcher = (budget = { searches: 90, units: 9000 }) =>
    new YouTubeWatcher({
      api: {
        searchVideos: async (query, since) => {
          if (state.error) throw state.error;
          state.searches.push({ query, since });
          return state.results.find((r) => query.toLowerCase().includes(r.match))?.ids ?? [];
        },
        getVideos: async (ids) => (state.videoCalls.push(ids), ids.flatMap((id) => state.catalogue.get(id) ?? [])),
      },
      feed: async (channelId) => state.feeds.get(channelId) ?? [],
      store: createYouTubeStore(t.db),
      logger,
      budget,
      now: () => clock,
    });
  return { state, watcher };
}

const items = () => t.db.coverageItem.findMany({ include: { game: true }, orderBy: [{ externalId: 'asc' }, { game: { name: 'asc' } }] });

describe('YouTubeWatcher', () => {
  it('searches one game per tick (alert first) and matches every result against every game', async () => {
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('s', video('s', { title: 'cozy', description: 'https://store.steampowered.com/app/4915690/' }));
    state.catalogue.set('t', video('t', { title: 'Next Station is... and PEAK after' }));
    state.catalogue.set('n', video('n', { title: 'totally unrelated' }));
    state.results = [{ match: 'next station', ids: ['s', 't', 'n'] }];

    expect(await watcher().tick()).toMatchObject({ searches: 1, units: 1, videos: 3, newItems: 3 });
    expect(state.searches).toEqual([{ query: '"next station is"', since: new Date('2026-10-10T12:00:00Z') }]); // first search: 7 days back
    expect((await items()).map((i) => [i.externalId, i.game.name, i.matchSource, i.type, i.status, i.url])).toEqual([
      ['s', 'Next Station is...', 'steam_link', 'video', 'pending', 'https://www.youtube.com/watch?v=s'],
      ['t', 'Next Station is...', 'title', 'video', 'pending', 'https://www.youtube.com/watch?v=t'],
      ['t', 'PEAK', 'title', 'video', 'pending', 'https://www.youtube.com/watch?v=t'],
    ]);
    expect(await getQuota(t.db, 'youtube:2026-10-17')).toEqual({ searches: 1, units: 1 });

    await watcher().tick(); // next tick: the other game
    expect(state.searches.map((s) => s.query)).toEqual(['"next station is"', '"peak"']);
    expect(await watcher().tick()).toMatchObject({ searches: 0 }); // both searched today
  });

  it('searches each game again a day later, since the last search minus an overlap', async () => {
    const { state, watcher } = fakeYouTube();
    await watcher().tick();
    await watcher().tick();
    clock = new Date('2026-10-18T12:00:00Z');
    await watcher().tick();
    expect(state.searches[2]).toEqual({ query: '"next station is"', since: new Date('2026-10-17T06:00:00Z') });
  });

  it('never exceeds the daily search budget, and resumes after midnight Pacific', async () => {
    const { state, watcher } = fakeYouTube();
    await watcher({ searches: 1, units: 9000 }).tick();
    await watcher({ searches: 1, units: 9000 }).tick();
    expect(state.searches).toHaveLength(1);
    clock = new Date('2026-10-18T07:00:00Z'); // 00:00 PDT
    await watcher({ searches: 1, units: 9000 }).tick();
    expect(state.searches).toHaveLength(2);
  });

  it('stops for the day when Google says the quota is exhausted', async () => {
    const { state, watcher } = fakeYouTube();
    state.error = new YouTubeApiError(403, 'quotaExceeded', 'YouTube search returned HTTP 403 (quotaExceeded)');
    await watcher().tick();
    state.error = null;
    await watcher().tick();
    expect(state.searches).toEqual([]);
    expect((await getQuota(t.db, 'youtube:2026-10-17')).searches).toBeGreaterThanOrEqual(90);
  });

  it('records a blocked channel’s video as blocked', async () => {
    await t.db.blockRule.create({ data: { workspaceId: 'default', platform: 'youtube', channelId: 'UC-t', createdBy: 'test' } });
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('t', video('t', { title: 'Next Station is... run' }));
    state.results = [{ match: 'next station', ids: ['t'] }];
    await watcher().tick();
    expect((await items())[0]).toMatchObject({ status: 'blocked', moderatedBy: expect.stringMatching(/^rule:/) });
  });

  it('watches the channel of an approved video and picks up its new uploads from the feed', async () => {
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('t', video('t', { channelId: 'UCfan', title: 'Next Station is... part 1' }));
    state.results = [{ match: 'next station', ids: ['t'] }];
    await watcher().tick();
    const [item] = await items();
    await moderate(t.db, item!.id, 'share', { kind: 'discord', id: '1', name: 'mod' }, clock);
    expect((await t.db.creator.findFirst({ where: { platformId: 'UCfan' } }))?.rssWatched).toBe(true);

    const fromFeed = { channelId: 'UCfan', categoryId: null }; // feeds carry no category
    state.feeds.set('UCfan', [
      video('new', { ...fromFeed, title: 'Next Station is... part 2', publishedAt: new Date('2026-10-17T11:00:00Z') }),
      video('ancient', { ...fromFeed, title: 'Next Station is... teaser', publishedAt: new Date('2026-09-01T00:00:00Z') }),
      video('other', { ...fromFeed, title: 'Minecraft', publishedAt: new Date('2026-10-17T10:00:00Z') }),
    ]);
    state.catalogue.set('new', video('new', { channelId: 'UCfan', title: 'Next Station is... part 2' })); // Gaming category
    clock = new Date('2026-10-17T12:01:30Z');
    state.videoCalls = [];
    expect(await watcher().tick()).toMatchObject({ feeds: 1, newItems: 1, units: 1 });
    expect(state.videoCalls).toEqual([['new']]); // only the matching entry was looked up
    expect((await items()).map((i) => i.externalId)).toEqual(['new', 't']);

    clock = new Date('2026-10-17T12:30:00Z');
    expect(await watcher().tick()).toMatchObject({ feeds: 0 }); // read again only after the feed interval
    await setWatched(t.db, 'UCfan', '', false);
  });

  it('refreshes stored API data before 30 days, and removes it when the video is gone', async () => {
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('a', video('a', { title: 'Next Station is... A' }));
    state.catalogue.set('b', video('b', { title: 'Next Station is... B' }));
    state.results = [{ match: 'next station', ids: ['a', 'b'] }];
    await watcher().tick();

    state.catalogue.set('a', video('a', { title: 'Next Station is... A (renamed)', views: 999 }));
    state.catalogue.delete('b');
    state.results = [];
    clock = new Date('2026-11-12T12:00:00Z'); // 26 days later
    expect(await watcher().tick()).toMatchObject({ refreshed: 1, removed: 1 });
    const [a, b] = await items();
    expect(a).toMatchObject({ title: 'Next Station is... A (renamed)', viewers: 999, apiFetchedAt: clock, apiDataRemovedAt: null });
    expect(b).toMatchObject({ title: REMOVED.title, creatorName: REMOVED.creatorName, thumbnailUrl: null, viewers: null, apiDataRemovedAt: clock });
  });

  it('only alert games’ videos reach Discord; videos share to the video channel', async () => {
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('t', video('t', { title: 'Next Station is... and PEAK' }));
    state.results = [{ match: 'next station', ids: ['t'] }];
    await watcher().tick();
    const sent: { channelId: string; message: OutgoingMessage }[] = [];
    const channel: CoverageChannel = { send: async (channelId, message) => (sent.push({ channelId, message }), { messageId: `m${sent.length}` }), edit: async () => {} };
    const publisher = new CoveragePublisher({ store: createCoverageStore(t.db), channel, logger, now: () => clock });
    await publisher.run();
    expect(sent.map((s) => [s.channelId, s.message.content])).toEqual([['mod', expect.stringContaining('Possible video of **Next Station is...**')]]);

    const nsiItem = (await items()).find((i) => i.gameId === nsiId)!;
    await moderate(t.db, nsiItem.id, 'share', { kind: 'discord', id: '1', name: 'mod' }, clock);
    await publisher.share(nsiItem.id);
    expect(sent[1]).toMatchObject({ channelId: 'yt', message: { content: expect.stringContaining('made a video about') } });
    expect((await items()).find((i) => i.gameId === peakId)?.moderationMessageId).toBeNull();
  });
});

describe('YouTubeWatcher, tenant isolation', () => {
  it('searches a game once for every workspace tracking it; each matches with its own rules', async () => {
    await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
    const b = await addGame(t.db, { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }, 'ws-b');
    await t.db.workspaceGame.update({ where: { id: b.id }, data: { aliases: ['nsi demo'], rejectWords: ['speedrun'] } });
    const { state, watcher } = fakeYouTube();
    state.catalogue.set('both', video('both', { title: 'Next Station is... first look' }));
    state.catalogue.set('alias', video('alias', { title: 'NSI demo gameplay' }));
    state.catalogue.set('veto', video('veto', { title: 'Next Station is... speedrun' }));
    state.results = [{ match: 'next station', ids: ['both', 'alias', 'veto'] }];

    await watcher().tick();
    expect(state.searches).toHaveLength(1);
    expect(state.searches[0]?.query).toContain('nsi demo'); // the query covers every workspace's aliases
    const rows = await t.db.coverageItem.findMany({ orderBy: [{ externalId: 'asc' }, { workspaceId: 'asc' }] });
    expect(rows.map((r) => [r.externalId, r.workspaceId])).toEqual([
      ['alias', 'ws-b'],
      ['both', 'default'],
      ['both', 'ws-b'],
      ['veto', 'default'],
    ]);
  });
});
