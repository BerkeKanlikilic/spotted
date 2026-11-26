import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { claimWorkspace, placeholderEmail, provisionDiscordUser, snowflakeTime } from '../src/storage/users.js';

const t = useTestDb();
const OWNER = '180000000000000000'; // fake snowflake from 2016

const newUser = (id: string, discordId: string, name = id) =>
  t.db.user.create({ data: { id, name, email: placeholderEmail(discordId) } });

describe('snowflakeTime', () => {
  it("reads a Discord account's creation time from its id", () => {
    expect(snowflakeTime('175928847299117063')).toEqual(new Date('2016-04-30T11:18:25.796Z')); // Discord's docs example
    expect(snowflakeTime(OWNER).getUTCFullYear()).toBe(2016);
    expect(() => snowflakeTime('12; drop table')).toThrow(/not a Discord id/);
  });
});

describe('provisionDiscordUser', () => {
  it('gives a first-time user a personal free workspace they own, and stores the server-owned Discord fields', async () => {
    await newUser('u1', '1290000000000000001', 'Ada');
    const result = await provisionDiscordUser(t.db, { userId: 'u1', discordId: '1290000000000000001' });

    expect(result).toMatchObject({ claimed: [], workspaceIds: [result.created] });
    const workspace = await t.db.workspace.findUniqueOrThrow({ where: { id: result.created! }, include: { memberships: true } });
    expect(workspace).toMatchObject({ name: "Ada's workspace", kind: 'personal', planId: 'free' });
    expect(workspace.memberships).toMatchObject([{ userId: 'u1', role: 'owner' }]);
    expect(await t.db.user.findUnique({ where: { id: 'u1' } })).toMatchObject({
      discordId: '1290000000000000001',
      discordCreatedAt: snowflakeTime('1290000000000000001'),
    });
  });

  it('is idempotent: a second sign-in creates nothing', async () => {
    await newUser('u1', '1290000000000000001');
    const first = await provisionDiscordUser(t.db, { userId: 'u1', discordId: '1290000000000000001' });
    const again = await provisionDiscordUser(t.db, { userId: 'u1', discordId: '1290000000000000001' });
    expect(again).toEqual({ workspaceIds: [first.created], claimed: [], created: null });
    expect(await t.db.workspace.count()).toBe(3); // default + research + the personal one
  });

  it('lands a pre-assigned Discord id in its workspace instead of a new one (how the instance owner reaches "default")', async () => {
    await claimWorkspace(t.db, 'default', OWNER);
    await newUser('owner', OWNER, 'Rui');
    const result = await provisionDiscordUser(t.db, { userId: 'owner', discordId: OWNER });

    expect(result).toEqual({ workspaceIds: ['default'], claimed: ['default'], created: null });
    expect(await t.db.membership.findMany({ where: { userId: 'owner' } })).toMatchObject([{ workspaceId: 'default', role: 'owner' }]);
    expect((await t.db.workspace.findUnique({ where: { id: 'default' } }))?.claimDiscordId).toBeNull();
    expect(await t.db.workspace.count()).toBe(2);
  });

  it('never hands a pre-assigned workspace to someone else', async () => {
    await claimWorkspace(t.db, 'default', OWNER);
    await newUser('other', '1290000000000000002');
    const result = await provisionDiscordUser(t.db, { userId: 'other', discordId: '1290000000000000002' });
    expect(result.claimed).toEqual([]);
    expect(await t.db.membership.findMany({ where: { workspaceId: 'default' } })).toEqual([]);
    expect((await t.db.workspace.findUnique({ where: { id: 'default' } }))?.claimDiscordId).toBe(OWNER);
  });
});
