import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { addGame, editWordList, setWordLists, WordRuleError, type TrackerWithGame } from '../src/storage/games.js';
import { workspaceScope, type WorkspaceScope } from '../src/storage/tenant.js';
import { fitsGameName } from '../src/storage/word-rules.js';

const t = useTestDb();
const game = { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' } as const;
let scope: WorkspaceScope;
let tracker: TrackerWithGame;

beforeEach(async () => {
  await t.db.user.create({ data: { id: 'alice', name: 'alice', email: '1@discord.placeholder.invalid', discordId: '1', username: 'alice', discordCreatedAt: new Date('2020-01-01T00:00:00Z') } });
  await t.db.membership.create({ data: { userId: 'alice', workspaceId: 'default' } });
  tracker = await addGame(t.db, { ...game, keywords: [...game.keywords] }, 'default');
  scope = await workspaceScope(t.db, 'alice', 'default');
});

describe('fitsGameName', () => {
  it('accepts the name, its parts and its joined form', () => {
    expect(fitsGameName('Next Station is...', 'Next Station is...')).toBe(true);
    expect(fitsGameName('next station', 'Next Station is...')).toBe(true);
    expect(fitsGameName('nextstationis', 'Next Station is...')).toBe(true);
    expect(fitsGameName('nextstation', 'Next Station is...')).toBe(true);
    expect(fitsGameName('PEAK', 'PEAK')).toBe(true);
    expect(fitsGameName('repo', 'R.E.P.O.')).toBe(true);
    expect(fitsGameName('Sinking Star', 'Order of the Sinking Star')).toBe(true);
  });

  it('refuses another game and a lone common word of the name', () => {
    expect(fitsGameName('Hollow Knight', 'Next Station is...')).toBe(false);
    expect(fitsGameName('next hollow', 'Next Station is...')).toBe(false);
    expect(fitsGameName('next', 'Next Station is...')).toBe(false);
    expect(fitsGameName('station', 'Next Station is...')).toBe(false);
  });
});

describe('plan limits on the lists (every write path)', () => {
  it('stops a fourth keyword and a sixth alias', async () => {
    await expect(setWordLists(t.db, tracker.id, { keywords: ['a b', 'c d', 'e f', 'g h'] })).rejects.toThrow(WordRuleError);
    await expect(setWordLists(t.db, tracker.id, { aliases: ['a', 'b', 'c', 'd', 'e', 'f'] })).rejects.toThrow(/5 aliases/);
    await setWordLists(t.db, tracker.id, { keywords: ['a b', 'c d', 'e f'], aliases: ['a', 'b', 'c', 'd', 'e'] });
    await expect(editWordList(t.db, tracker.id, 'aliases', 'add', 'f')).rejects.toThrow(WordRuleError);
    await expect(editWordList(t.db, tracker.id, 'keywords', 'add', 'g h')).rejects.toThrow(WordRuleError);
  });

  it('holds for a new game too, and comes from the plan', async () => {
    const many = { steamAppId: 2, name: 'Other', keywords: ['a b', 'c d', 'e f', 'g h'], mode: 'observe' } as const;
    await expect(addGame(t.db, { ...many, keywords: [...many.keywords] }, 'default')).rejects.toThrow(WordRuleError);
    await t.db.plan.update({ where: { id: 'free' }, data: { maxKeywords: 4 } });
    await expect(addGame(t.db, { ...many, keywords: [...many.keywords] }, 'default')).resolves.toBeDefined();
  });

  it('refuses a very long phrase', async () => {
    await expect(setWordLists(t.db, tracker.id, { aliases: ['x'.repeat(101)] })).rejects.toThrow(WordRuleError);
  });

  it('leaves the internal research workspace alone', async () => {
    const research = await addGame(t.db, { steamAppId: 3, name: 'Research', keywords: ['a b', 'c d', 'e f', 'g h'], mode: 'observe' }, 'research');
    await expect(setWordLists(t.db, research.id, { aliases: ['a', 'b', 'c', 'd', 'e', 'f'] })).resolves.toBeDefined();
  });

  it('lets a list already over the limit shrink', async () => {
    await t.db.workspaceGame.update({ where: { id: tracker.id }, data: { aliases: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } });
    await expect(setWordLists(t.db, tracker.id, { aliases: ['a', 'b', 'c', 'd', 'e', 'f'] })).resolves.toBeDefined();
  });
});

describe('dashboard word rules', () => {
  it('refuses a keyword outside the game name', async () => {
    await expect(scope.setWordLists(tracker.id, { keywords: ['next station is', 'Hollow Knight'] })).rejects.toThrow(/isn’t part of your game’s name/);
    expect((await scope.setWordLists(tracker.id, { keywords: ['next station is', 'nextstationis'] }))?.keywords).toHaveLength(2);
  });

  it('refuses a common word as an alias', async () => {
    await expect(scope.setWordLists(tracker.id, { aliases: ['gameplay'] })).rejects.toThrow(/too common/);
    expect((await scope.setWordLists(tracker.id, { aliases: ['sonraki durak'] }))?.aliases).toEqual(['sonraki durak']);
  });

  it('refuses another game we know of, under any spelling', async () => {
    await addGame(t.db, { steamAppId: 7, name: 'Hollow Knight', keywords: ['hollow knight'], mode: 'observe' }, 'research');
    await expect(scope.setWordLists(tracker.id, { aliases: ['hollow-knight'] })).rejects.toThrow(/another game \(Hollow Knight\)/);
  });

  it('refuses another game Twitch has a category for, trying the title-cased name', async () => {
    const asked: string[][] = [];
    const catalog = { byNames: async (names: string[]) => (asked.push(names), [{ id: '1', name: 'Silksong', igdbId: null }]) };
    await expect(scope.setWordLists(tracker.id, { aliases: ['silksong'] }, catalog)).rejects.toThrow(/another game \(Silksong\)/);
    expect(asked[0]).toEqual(['silksong', 'Silksong']);
  });

  it('a failed Twitch lookup does not block a save', async () => {
    const catalog = { byNames: async () => Promise.reject(new Error('Twitch is down')) };
    expect((await scope.setWordLists(tracker.id, { aliases: ['sonraki durak'] }, catalog))?.aliases).toEqual(['sonraki durak']);
  });

  it('checks only added words: a saved list stays valid', async () => {
    await t.db.workspaceGame.update({ where: { id: tracker.id }, data: { aliases: ['gameplay'] } });
    expect((await scope.setWordLists(tracker.id, { aliases: ['gameplay', 'sonraki durak'] }))?.aliases).toEqual(['gameplay', 'sonraki durak']);
  });

  it('checks a new game before it is added', async () => {
    await expect(scope.checkWords('Other Game', { keywords: ['Hollow Knight'], aliases: [] })).rejects.toThrow(WordRuleError);
    await expect(scope.checkWords('Other Game', { keywords: ['other game'], aliases: Array.from({ length: 6 }, (_, i) => `alias ${i}`) })).rejects.toThrow(/5 aliases/);
    await expect(scope.checkWords('Other Game', { keywords: ['other game'], aliases: ['og'] })).rejects.toThrow(/too common/);
  });

  it('reports the limits for the settings page', async () => {
    expect(await scope.wordLimits()).toEqual({ keywords: 3, aliases: 5 });
  });
});
