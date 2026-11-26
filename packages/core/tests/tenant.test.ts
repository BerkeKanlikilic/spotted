import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { getItem } from '../src/storage/coverage.js';
import { addGame } from '../src/storage/games.js';
import { ForbiddenError, listMemberships, workspaceScope } from '../src/storage/tenant.js';

const t = useTestDb();
const actor = { kind: 'discord', id: '1', name: 'alice' } as const;
let aliceItem: string;
let bobItem: string;

/** Alice owns "default", Bob owns "ws-b"; both track the same game and have one pending item each. */
beforeEach(async () => {
  await t.db.workspace.create({ data: { id: 'ws-b', name: 'B', planId: 'free' } });
  const user = (id: string, discordId: string) =>
    t.db.user.create({ data: { id, name: id, email: `${discordId}@discord.placeholder.invalid`, discordId, username: id, discordCreatedAt: new Date('2020-01-01T00:00:00Z') } });
  await user('alice', '1');
  await user('bob', '2');
  await t.db.membership.create({ data: { userId: 'alice', workspaceId: 'default' } });
  await t.db.membership.create({ data: { userId: 'bob', workspaceId: 'ws-b' } });

  const game = { steamAppId: 4915690, name: 'Next Station is...', keywords: ['next station is'], mode: 'alert' } as const;
  const a = await addGame(t.db, { ...game, keywords: [...game.keywords] }, 'default');
  const b = await addGame(t.db, { ...game, keywords: [...game.keywords] }, 'ws-b');
  const creator = await t.db.creator.create({ data: { platform: 'twitch', platformId: 'c1', displayName: 'Streamer', url: 'https://twitch.tv/s' } });
  const item = (tracker: typeof a, externalId: string) =>
    t.db.coverageItem.create({
      data: {
        workspaceId: tracker.workspaceId,
        gameId: tracker.gameId,
        workspaceGameId: tracker.id,
        platform: 'twitch',
        type: 'stream',
        externalId,
        creatorId: creator.id,
        url: 'https://twitch.tv/s',
        title: 'Next Station is... first look',
        creatorName: 'Streamer',
        publishedAt: new Date(),
        matchSource: 'title',
        status: 'pending',
      },
    });
  aliceItem = (await item(a, 's1')).id;
  bobItem = (await item(b, 's1')).id;
});

describe('workspaceScope (tenant isolation)', () => {
  it('refuses a workspace the user is not a member of', async () => {
    await expect(workspaceScope(t.db, 'alice', 'ws-b')).rejects.toThrow(ForbiddenError);
    await expect(workspaceScope(t.db, 'nobody', 'default')).rejects.toThrow(ForbiddenError);
    expect((await listMemberships(t.db, 'alice')).map((m) => m.workspaceId)).toEqual(['default']);
  });

  it("never reads another workspace's item", async () => {
    const scope = await workspaceScope(t.db, 'alice', 'default');
    expect((await scope.getItem(aliceItem))?.id).toBe(aliceItem);
    expect(await scope.getItem(bobItem)).toBeNull();
    expect((await scope.listTrackers()).map((tr) => tr.workspaceId)).toEqual(['default']);
  });

  it("never moderates another workspace's item", async () => {
    const scope = await workspaceScope(t.db, 'alice', 'default');
    expect(await scope.moderate(bobItem, 'block', actor)).toBeNull();
    expect((await getItem(t.db, bobItem))?.status).toBe('pending');
    expect(await t.db.blockRule.count()).toBe(0);

    expect(await scope.moderate(aliceItem, 'block', actor)).toMatchObject({ changed: true, rule: { workspaceId: 'default' } });
    expect((await getItem(t.db, bobItem))?.status).toBe('pending'); // same channel, other workspace
  });

  it('sets the bot language of its own workspace only', async () => {
    const scope = await workspaceScope(t.db, 'alice', 'default');
    await scope.setLanguage('tr');
    expect((await scope.workspace()).language).toBe('tr');
    expect((await t.db.workspace.findUniqueOrThrow({ where: { id: 'ws-b' } })).language).toBe('en');
    expect((await getItem(t.db, aliceItem))?.workspace.language).toBe('tr');
    expect((await getItem(t.db, bobItem))?.workspace.language).toBe('en');
    await expect(workspaceScope(t.db, 'bob', 'default')).rejects.toThrow(ForbiddenError);
  });

  it('writes the sample item in the workspace language', async () => {
    const scope = await workspaceScope(t.db, 'alice', 'default');
    await scope.setLanguage('tr');
    const tracker = await scope.alertTracker();
    const item = await scope.createTestItem(tracker!.id);
    expect(item).toMatchObject({ title: '[TEST] Oyun: Next Station is... — Spotted’dan bir örnek', language: 'tr', workspace: { language: 'tr' } });
  });
});
