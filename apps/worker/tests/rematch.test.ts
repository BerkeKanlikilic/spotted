import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { addGame } from '@spotted/core/storage/games';
import type { LiveStream, MatchingRules } from '@spotted/core/types';
import { parseAliasRows, suggestAliases, type AliasGame, type AliasSighting } from '../src/admin/aliases.js';
import { computeRematch, rematch, renderRematchMarkdown, type RematchGameInput } from '../src/report/rematch.js';
import { listTitleOnly, renderTitleOnlyMarkdown, titleOnlyCsvRow } from '../src/report/title-only.js';
import { recordSighting } from '../src/storage/sightings.js';

const WINDOW = { since: new Date('2026-10-10T00:00:00Z'), until: new Date('2026-10-17T00:00:00Z'), days: 7 };

/** One game tracked by one workspace (`trackers` overrides for several). */
const game = ({
  keywords = ['Schedule I'],
  aliases = [],
  rejectWords = [],
  ...overrides
}: Partial<RematchGameInput> & Partial<MatchingRules> = {}): RematchGameInput => ({
  id: 'g1',
  name: 'Schedule I',
  mode: 'observe',
  trackers: [{ keywords, aliases, rejectWords }],
  ...overrides,
});

describe('rematch', () => {
  it('counts a title any tracking workspace matches; each keeps its own reject words', () => {
    const report = rematch(
      [
        game({
          trackers: [
            { keywords: ['Schedule I'], aliases: [], rejectWords: ['leaks'] },
            { keywords: ['Schedule I'], aliases: ['schedule one'], rejectWords: [] },
          ],
        }),
      ],
      [
        { gameId: 'g1', titles: ['Schedule One empire'], titleMatches: false }, // the second workspace's alias
        { gameId: 'g1', titles: ['Schedule I leaks'], titleMatches: true }, // vetoed by the first only
      ],
      WINDOW,
    );
    expect(report.after).toMatchObject({ caught: 2, total: 2 });
    expect(report.games[0]).toMatchObject({ aliases: ['schedule one'], rejectWords: ['leaks'] });
  });

  it('compares recorded matches with the current matcher over stored titles, per game', () => {
    const report = rematch(
      [game({ aliases: ['schedule one'] }), game({ id: 'g2', name: 'Peak', keywords: ['Peak'] })],
      [
        { gameId: 'g1', titles: ['Schedule I day 3'], titleMatches: true },
        { gameId: 'g1', titles: ['schedule 1 grind'], titleMatches: false }, // numerals: gained
        { gameId: 'g1', titles: ['Schedule One empire'], titleMatches: false }, // alias: gained
        { gameId: 'g1', titles: ['just chatting'], titleMatches: false },
        { gameId: 'g2', titles: ['PEAK with friends'], titleMatches: true },
      ],
      WINDOW,
    );
    expect(report).toMatchObject({ before: { caught: 2, total: 5 }, after: { caught: 4, total: 5 }, gained: 2, lost: 0 });
    expect(report.games.map((g) => [g.name, g.before.caught, g.after.caught, g.gained, g.generic])).toEqual([
      ['Schedule I', 1, 3, 2, false],
      ['Peak', 1, 1, 0, true],
    ]);
  });

  it('keeps a recorded match whose matching title was never stored, unless a reject word now vetoes', () => {
    const report = rematch(
      [game({ rejectWords: ['leaks'] })],
      [
        { gameId: 'g1', titles: ['chill stream'], titleMatches: true }, // matched on a later, unstored title
        { gameId: 'g1', titles: ['Schedule I leaks'], titleMatches: true }, // now vetoed
        { gameId: 'g1', titles: ['chill', 'Schedule I later'], titleMatches: true }, // any stored title counts
      ],
      WINDOW,
    );
    expect(report).toMatchObject({ before: { caught: 3 }, after: { caught: 2 }, lost: 1, unstored: 1 });
  });

  it('renders recorded vs now side by side', () => {
    const markdown = renderRematchMarkdown(
      rematch([game()], [{ gameId: 'g1', titles: ['schedule 1'], titleMatches: false }], WINDOW),
    );
    expect(markdown).toContain('**Title-match recall: 0% recorded → 100% with the current matcher (+1 of 1 category streams).**');
    expect(markdown).toContain('| Schedule I *(small sample)* | 1 | — | — | +1 | 1 | 0 | — | — |');
  });
});

const t = useTestDb();
const NOW = new Date('2026-10-17T12:00:00Z');
let n = 0;
const stream = (overrides: Partial<LiveStream> = {}): LiveStream => {
  n++;
  return {
    platform: 'twitch',
    streamId: `s${n}`,
    channelId: `c${n}`,
    channelName: `Creator ${n}`,
    channelUrl: `https://www.twitch.tv/c${n}`,
    title: 'some stream',
    categoryName: 'Games + Demos',
    language: 'en',
    viewerCount: 4,
    startedAt: NOW,
    thumbnailUrl: null,
    ...overrides,
  };
};

describe('computeRematch', () => {
  it('reads category sightings with all their stored titles from the database', async () => {
    const g = await addGame(t.db, { steamAppId: 1, name: 'Schedule I', keywords: ['Schedule I'], mode: 'observe', twitchCategoryId: '9' }, 'research');
    const at = new Date('2026-10-16T10:00:00Z');
    const s = stream({ title: 'chill' });
    await recordSighting(t.db, g.gameId, s, { source: 'category', titleMatches: false }, at);
    await recordSighting(t.db, g.gameId, { ...s, title: 'schedule 1 later' }, { source: 'category', titleMatches: false }, at);
    await recordSighting(t.db, g.gameId, stream(), { source: 'title', titleMatches: true }, at); // not ground truth
    const report = await computeRematch(t.db, 7, NOW);
    expect(report).toMatchObject({ before: { caught: 0, total: 1 }, after: { caught: 1, total: 1 } });
  });
});

describe('title-only report', () => {
  it('lists title and alias sightings with channel, URL and every title', async () => {
    const g = await addGame(t.db, { steamAppId: 2, name: 'MISERY', keywords: ['MISERY'], mode: 'observe' }, 'research');
    const at = new Date('2026-10-16T10:00:00Z');
    const s = stream({ title: 'The Burning Misery that is Dark Souls 3', channelName: 'Souls|Fan' });
    await recordSighting(t.db, g.gameId, s, { source: 'title', titleMatches: true }, at);
    await recordSighting(t.db, g.gameId, { ...s, title: 'misery run 2' }, { source: 'title', titleMatches: true }, at);
    await recordSighting(t.db, g.gameId, stream(), { source: 'alias', titleMatches: true }, at);
    await recordSighting(t.db, g.gameId, stream(), { source: 'category', titleMatches: true }, at); // excluded
    await recordSighting(t.db, g.gameId, stream(), { source: 'title', titleMatches: true }, new Date('2026-09-01T00:00:00Z'));

    const rows = await listTitleOnly(t.db, 7, NOW);
    expect(rows.map((r) => [r.matchedVia, r.channel, r.titles])).toEqual([
      ['title', 'Souls|Fan', ['The Burning Misery that is Dark Souls 3', 'misery run 2']],
      ['alias', expect.stringMatching(/^Creator/), ['some stream']],
    ]);
    expect(titleOnlyCsvRow(rows[0]!)).toEqual([
      '2026-10-16 10:00',
      'MISERY',
      'twitch',
      'title',
      'Souls|Fan',
      expect.stringMatching(/^https:\/\/www\.twitch\.tv\//),
      '4',
      'en',
      'Games + Demos',
      'The Burning Misery that is Dark Souls 3 ⏵ misery run 2',
      '',
    ]);
    expect(renderTitleOnlyMarkdown(rows, 7)).toContain('[Souls\\|Fan](https://www.twitch.tv/');
  });
});

describe('alias suggestions', () => {
  const games: AliasGame[] = [
    { id: 'inv', name: 'Invokyr', steamAppId: 1, keywords: ['Invokyr'], aliases: [], rejectWords: [] },
    { id: 'oots', name: 'Order of the Sinking Star', steamAppId: 2, keywords: ['Order of the Sinking Star'], aliases: [], rejectWords: [] },
    { id: 'other', name: 'Board Thing', steamAppId: 3, keywords: ['Board Thing'], aliases: [], rejectWords: [] },
  ];
  const rows: AliasSighting[] = [
    ...['a', 'b', 'c', 'd'].map((c) => ({ gameId: 'inv', creatorId: c, titles: [`Jumanji night with ${c}`] })),
    ...['a', 'a', 'a', 'a'].map((c, i) => ({ gameId: 'inv', creatorId: c, titles: [`vitruthbombs ep ${i}`] })), // one creator
    ...['a', 'b', 'c'].map((c) => ({ gameId: 'inv', creatorId: c, titles: [`dice roll ${c}`] })),
    ...['x', 'y', 'z'].map((c) => ({ gameId: 'other', creatorId: c, titles: ['dice roll'] })), // dice roll: known FPs
    { gameId: 'inv', creatorId: 'e', titles: ['Invokyr is here'] }, // already matched
    ...['p', 'q'].map((c) => ({ gameId: 'oots', creatorId: c, titles: ['OOTSS puzzles'] })),
  ];

  it('mines phrases from missed category streams by distinct creators and drops known false positives', () => {
    const suggestions = suggestAliases(games, rows);
    expect(suggestions.map((s) => [s.game, s.value, s.creators, s.falsePositives, s.source])).toEqual([
      ['Invokyr', 'jumanji', 4, 0, 'mined'],
      ['Order of the Sinking Star', 'ootss', 2, 0, 'acronym'],
    ]);
  });

  it('validates a reviewed CSV', () => {
    const { rows: ok, errors } = parseAliasRows([
      { steamAppId: '1', kind: 'alias', value: 'jumanji' },
      { steamAppId: '2', kind: '', value: 'ootss' },
      { steamAppId: '1', kind: 'reject', value: 'jumanji movie' },
      { steamAppId: 'x', kind: 'alias', value: 'a' },
      { steamAppId: '1', kind: 'maybe', value: 'b' },
      { steamAppId: '1', kind: 'alias', value: '!!' },
    ]);
    expect(ok.map((r) => [r.steamAppId, r.kind, r.value])).toEqual([
      [1, 'alias', 'jumanji'],
      [2, 'alias', 'ootss'],
      [1, 'reject', 'jumanji movie'],
    ]);
    expect(errors).toHaveLength(3);
  });
});
