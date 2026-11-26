import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { addGame } from '@spotted/core/storage/games';
import { searchPhrases } from '@spotted/core/types';
import { listKeywordUse, renderKeywordUse } from '../src/report/keywords.js';

const t = useTestDb();
const now = new Date('2026-10-30T12:00:00Z');

describe('keyword report', () => {
  it('counts items per keyword outside categories and the research workspace', async () => {
    const game = { steamAppId: 1, name: 'Game One', keywords: ['game one'], mode: 'alert' } as const;
    const own = await addGame(t.db, { ...game, keywords: ['game one'] }, 'default');
    const research = await addGame(t.db, { ...game, keywords: ['game one'], mode: 'observe' }, 'research');
    const creator = await t.db.creator.create({ data: { platform: 'twitch', platformId: 'c', displayName: 'C', url: 'https://twitch.tv/c' } });
    let n = 0;
    const item = (tracker: typeof own, o: { matchedKeyword?: string; matchSource: 'alias' | 'category' | 'title'; status: 'pending' | 'approved_silent'; discoveredAt?: Date }) =>
      t.db.coverageItem.create({
        data: { workspaceId: tracker.workspaceId, gameId: tracker.gameId, workspaceGameId: tracker.id, platform: 'twitch', type: 'stream', externalId: `e${++n}`, creatorId: creator.id, url: 'https://twitch.tv/c', title: 't', creatorName: 'C', publishedAt: now, discoveredAt: now, ...o },
      });
    await item(own, { matchedKeyword: 'hidden game', matchSource: 'alias', status: 'pending' });
    await item(own, { matchedKeyword: 'hidden game', matchSource: 'alias', status: 'approved_silent' });
    await item(own, { matchSource: 'category', status: 'approved_silent' });
    await item(own, { matchedKeyword: 'old', matchSource: 'alias', status: 'pending', discoveredAt: new Date('2026-01-01T00:00:00Z') });
    await item(research, { matchedKeyword: 'research only', matchSource: 'alias', status: 'pending' });

    const rows = await listKeywordUse(t.db, 30, now);
    expect(rows).toEqual([expect.objectContaining({ game: 'Game One', keyword: 'hidden game', source: 'alias', items: 2, approved: 1 })]);
    expect(renderKeywordUse(rows, 30)).toContain('| hidden game | alias | 2 | 1 |');
  });
});

describe('searchPhrases', () => {
  const rules = (keywords: string[], aliases: string[], mode: 'alert' | 'observe' = 'alert') => ({ keywords, aliases, rejectWords: [], mode });

  it('gives every workspace a turn, so a long list can’t push another out of the 10 phrases', () => {
    const greedy = rules(['a1', 'a2', 'a3'], ['a4', 'a5', 'a6', 'a7', 'a8']);
    const other = rules(['b1'], ['b2']);
    const phrases = searchPhrases([greedy, other]).slice(0, 10);
    expect(phrases).toContain('b1');
    expect(phrases).toContain('b2');
  });

  it('puts keywords before aliases and alert trackers first', () => {
    expect(searchPhrases([rules(['r'], ['ra'], 'observe'), rules(['k'], ['ka'])])).toEqual(['k', 'r', 'ka', 'ra']);
  });
});
