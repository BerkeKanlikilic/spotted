// The round 4 expand migration against round 3 shaped data (what production holds): one
// workspace with the owner's alert game, its moderation history and block rules, plus observe games.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DIR = path.resolve(import.meta.dirname, '../prisma/migrations');
const TARGET = '20261019100000_workspace_games';
const sql = (name: string) => readFileSync(path.join(DIR, name, 'migration.sql'), 'utf8');

let db: PGlite;
const rows = async <T>(query: string) => (await db.query<T>(query)).rows;

beforeAll(async () => {
  db = await PGlite.create();
  const names = readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of names.filter((n) => n < TARGET)) await db.exec(sql(name));

  // Round 3 data: "default" holds everything (the workspace migration seeded it).
  await db.exec(`
    INSERT INTO "Game" ("id", "workspaceId", "steamAppId", "name", "keywords", "aliases", "rejectWords", "mode", "isActive",
      "moderationChannelId", "streamChannelId", "videoChannelId", "fallbackChannelId", "minViewers", "autoApproveCategoryMatches", "twitchCategoryId")
    VALUES
      ('nsi', 'default', 4915690, 'Next Station is...', '{next station is,next station}', '{}', '{}', 'alert', true, 'mod', 'streams', 'yt', 'coverage', 2, true, '2129220622'),
      ('misery', 'default', 1, 'MISERY', '{MISERY}', '{misery zone}', '{dark souls}', 'observe', true, NULL, NULL, NULL, NULL, 0, true, NULL),
      ('old', 'default', 2, 'Old', '{old}', '{}', '{}', 'observe', false, NULL, NULL, NULL, NULL, 0, true, NULL);
    INSERT INTO "Creator" ("id", "platform", "platformId", "displayName", "url", "lastSeenAt")
    VALUES ('c1', 'youtube', 'UC1', 'Tacos', 'https://youtube.com/channel/UC1', now()),
           ('c2', 'twitch', 't2', 'Fox', 'https://twitch.tv/fox', now());
    INSERT INTO "Sighting" ("id", "gameId", "creatorId", "platform", "streamId", "title", "viewerCount", "peakViewers", "startedAt", "matchSource", "titleMatches")
    VALUES ('s1', 'nsi', 'c2', 'twitch', 'st1', 'demos!', 3, 9, now(), 'category', false);
    INSERT INTO "CoverageItem" ("id", "workspaceId", "gameId", "platform", "type", "externalId", "sightingId", "creatorId", "url", "title",
      "creatorName", "publishedAt", "matchSource", "status", "moderatedBy")
    VALUES
      ('i1', 'default', 'nsi', 'twitch', 'stream', 'st1', 's1', 'c2', 'u', 't', 'Fox', now(), 'category', 'auto_approved', 'auto'),
      ('i2', 'default', 'nsi', 'youtube', 'video', 'v1', NULL, 'c1', 'u', 't', 'Tacos', now(), 'title', 'blocked', 'discord:1:Rui'),
      ('i3', 'default', 'misery', 'youtube', 'video', 'v2', NULL, 'c1', 'u', 't', 'Tacos', now(), 'title', 'pending', NULL);
    INSERT INTO "BlockRule" ("id", "workspaceId", "platform", "channelId", "createdBy") VALUES ('r1', 'default', 'youtube', 'UC1', 'discord:1:Rui');
  `);
  await db.exec(sql(TARGET));
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe(`migration ${TARGET}`, () => {
  it('creates the research workspace and moves the observe watchlist there; alert games stay', async () => {
    expect(await rows(`SELECT "id", "kind" FROM "Workspace" ORDER BY "id"`)).toEqual([
      { id: 'default', kind: 'personal' },
      { id: 'research', kind: 'research' },
    ]);
    expect(
      await rows(`SELECT "gameId", "workspaceId", "mode", "isActive", "keywords", "aliases", "rejectWords" FROM "WorkspaceGame" ORDER BY "gameId"`),
    ).toEqual([
      { gameId: 'misery', workspaceId: 'research', mode: 'observe', isActive: true, keywords: ['MISERY'], aliases: ['misery zone'], rejectWords: ['dark souls'] },
      { gameId: 'nsi', workspaceId: 'default', mode: 'alert', isActive: true, keywords: ['next station is', 'next station'], aliases: [], rejectWords: [] },
      { gameId: 'old', workspaceId: 'research', mode: 'observe', isActive: false, keywords: ['old'], aliases: [], rejectWords: [] },
    ]);
    expect(
      await rows(`SELECT "moderationChannelId", "streamChannelId", "videoChannelId", "fallbackChannelId", "minViewers" FROM "WorkspaceGame" WHERE "gameId" = 'nsi'`),
    ).toEqual([{ moderationChannelId: 'mod', streamChannelId: 'streams', videoChannelId: 'yt', fallbackChannelId: 'coverage', minViewers: 2 }]);
  });

  it("links every item to its tracker; observe games' items move with them, block rules stay", async () => {
    expect(await rows(`SELECT "id", "workspaceId", "workspaceGameId" FROM "CoverageItem" ORDER BY "id"`)).toEqual([
      { id: 'i1', workspaceId: 'default', workspaceGameId: 'wg_nsi' },
      { id: 'i2', workspaceId: 'default', workspaceGameId: 'wg_nsi' },
      { id: 'i3', workspaceId: 'research', workspaceGameId: 'wg_misery' },
    ]);
    expect(await rows(`SELECT "workspaceId" FROM "BlockRule"`)).toEqual([{ workspaceId: 'default' }]);
  });

  it('is safe to re-run: the data steps change nothing the second time', async () => {
    const data = sql(TARGET);
    const steps = data.slice(data.indexOf('-- Data:'), data.lastIndexOf('COMMIT;'));
    const before = await rows(`SELECT count(*)::int AS n FROM "WorkspaceGame"`);
    await db.exec(steps);
    expect(await rows(`SELECT count(*)::int AS n FROM "WorkspaceGame"`)).toEqual(before);
    expect(await rows(`SELECT count(*)::int AS n FROM "Workspace"`)).toEqual([{ n: 2 }]);
  });

  it('keeps the round 3 worker working while a deploy switches over', async () => {
    // Its reads (old Game columns) and its coverage inserts (no workspaceGameId) still succeed.
    expect(await rows(`SELECT "keywords", "mode", "isActive", "moderationChannelId" FROM "Game" WHERE "id" = 'nsi'`)).toHaveLength(1);
    await db.exec(`
      INSERT INTO "CoverageItem" ("id", "workspaceId", "gameId", "platform", "type", "externalId", "creatorId", "url", "title",
        "creatorName", "publishedAt", "matchSource", "status")
      VALUES ('i4', 'default', 'nsi', 'twitch', 'stream', 'st2', 'c2', 'u', 't', 'Fox', now(), 'title', 'pending');
    `);
    // What linkUntrackedItems (@spotted/core) runs each cycle until the contract migration:
    await db.exec(`
      UPDATE "CoverageItem" c SET "workspaceGameId" = wg."id" FROM "WorkspaceGame" wg
      WHERE c."workspaceGameId" IS NULL AND wg."gameId" = c."gameId" AND wg."workspaceId" = c."workspaceId"`);
    expect(await rows(`SELECT "workspaceGameId" FROM "CoverageItem" WHERE "id" = 'i4'`)).toEqual([{ workspaceGameId: 'wg_nsi' }]);
  });
});
