import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { addGame } from '@spotted/core/storage/games';
import type { LiveStream } from '@spotted/core/types';
import { computeAccuracy, headline, recall, renderAccuracyMarkdown } from '../src/report/accuracy.js';
import { recordSighting } from '../src/storage/sightings.js';

const NOW = new Date('2026-10-23T12:00:00Z');
const t = useTestDb();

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
    categoryName: null,
    language: 'en',
    viewerCount: 1,
    startedAt: NOW,
    thumbnailUrl: null,
    ...overrides,
  };
};

async function fixtures() {
  const peak = await addGame(t.db, { steamAppId: 1, name: 'PEAK', keywords: ['peak'], mode: 'observe', twitchCategoryId: '10' }, 'research');
  const small = await addGame(t.db, { steamAppId: 2, name: 'Tiny Game', keywords: ['tiny game'], mode: 'observe', twitchCategoryId: '20' }, 'research');
  const nsi = await addGame(t.db, { steamAppId: 3, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' }, 'default');
  await addGame(t.db, { steamAppId: 4, name: 'Unseen', keywords: ['unseen'], mode: 'observe' }, 'research');
  const at = new Date('2026-10-22T12:00:00Z');
  // PEAK: 20 Twitch category streams, 5 with the name in the title; 4 Kick ones, 3 named.
  for (let i = 0; i < 20; i++) {
    await recordSighting(t.db, peak.gameId, stream({ language: i < 15 ? 'en' : 'tr' }), { source: 'category', titleMatches: i < 5 }, at);
  }
  for (let i = 0; i < 4; i++) {
    await recordSighting(t.db, peak.gameId, stream({ platform: 'kick', language: 'tr' }), { source: 'category', titleMatches: i < 3 }, at);
  }
  // Tiny Game: 2 category streams (small sample), both named; 1 title-only sighting.
  await recordSighting(t.db, small.gameId, stream(), { source: 'category', titleMatches: true }, at);
  await recordSighting(t.db, small.gameId, stream(), { source: 'category', titleMatches: true }, at);
  await recordSighting(t.db, small.gameId, stream(), { source: 'title', titleMatches: true }, at);
  // The alert game (no category): 2 title sightings by the same creator, one outside the window.
  await recordSighting(t.db, nsi.gameId, stream({ channelId: 'title-fan' }), { source: 'title', titleMatches: true }, at);
  await recordSighting(t.db, nsi.gameId, stream({ channelId: 'title-fan' }), { source: 'title', titleMatches: true }, new Date('2026-10-01T00:00:00Z'));
}

describe('accuracy report', () => {
  it('computes pooled, per-platform and per-game title-match recall over the window', async () => {
    await fixtures();
    const report = await computeAccuracy(t.db, 7, NOW);

    expect(report.recall).toMatchObject({ caught: 10, total: 26 });
    expect(report.recallByPlatform.twitch).toMatchObject({ caught: 7, total: 22 });
    expect(report.recallByPlatform.kick).toMatchObject({ caught: 3, total: 4 });
    expect(report.medianGameRecall).toBeCloseTo(8 / 24); // only PEAK has 20+ category streams
    expect(report.gamesInMedian).toBe(1);

    expect(report.games.map((g) => [g.name, g.categorySightings, g.titleSightings])).toEqual([
      ['PEAK', 24, 0],
      ['Tiny Game', 2, 1],
      ['Next Station is...', 0, 1],
      ['Unseen', 0, 0],
    ]);
    expect(report.titleOnlyGames).toEqual([
      { name: 'Next Station is...', titleSightings: 1 },
      { name: 'Unseen', titleSightings: 0 },
    ]);
    expect(report.platforms).toEqual([
      { platform: 'kick', sightings: 4, creators: 4 },
      { platform: 'twitch', sightings: 24, creators: 24 },
    ]);
    expect(report.languages[0]).toEqual({ language: 'en', sightings: 19 });
    expect(report.recallByLanguage[0]?.language).toBe('en');
    expect(report.recallByLanguage.every((l) => l.recall.total > 0)).toBe(true);
  });

  it('renders the headline first and flags small samples', async () => {
    await fixtures();
    const markdown = renderAccuracyMarkdown(await computeAccuracy(t.db, 7, NOW));
    expect(markdown.split('\n')[2]).toBe(
      '**Title matching would have caught 38% of streams for games that have a category (10 of 26).**',
    );
    expect(markdown).toContain('| Tiny Game | observe | 2 | — | 1 |');
    expect(markdown).toContain('1 of 2 were found at all by title matching.');
  });

  it('says so when there is no ground truth yet', async () => {
    const report = await computeAccuracy(t.db, 7, NOW);
    expect(headline(report)).toMatch(/recall is unknown/);
    expect(renderAccuracyMarkdown(report)).toContain('No game has 20+ category streams yet');
  });
});

describe('recall', () => {
  it('gives a Wilson interval that stays inside 0–1', () => {
    const r = recall(1, 4);
    expect(r.rate).toBe(0.25);
    expect(r.ci95![0]).toBeGreaterThan(0);
    expect(r.ci95![1]).toBeLessThan(1);
    expect(recall(0, 0)).toEqual({ caught: 0, total: 0, rate: null, ci95: null });
  });
});
