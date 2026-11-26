// Users come from Discord sign-in (Better Auth creates the User and its Discord Account). What
// happens next is decided here, so it is the same for every caller and testable without a browser.
import type { Db, Workspace } from '@spotted/db';

/** Discord's epoch (2015-01-01T00:00:00Z): a snowflake's top 42 bits are milliseconds since then. */
const DISCORD_EPOCH = 1_420_070_400_000n;

/** When a Discord user (or guild, channel…) was created, from its id. */
export function snowflakeTime(id: string): Date {
  if (!/^\d{17,20}$/.test(id)) throw new Error(`not a Discord id: "${id}"`);
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
}

const DAY = 86_400_000;

export type AccountAgeBlock = { code: 'unknownAge'; params: Record<string, never> } | { code: 'tooNew'; params: { age: number; minDays: number; left: number } };

/**
 * Why this account can't add a game yet (they can sign in, look around, and come back), or null. A
 * throwaway account per free game is what the age limit stops; a threshold of 0 turns it off.
 */
export function accountAgeCheck(discordCreatedAt: Date | null | undefined, minDays: number, now: Date = new Date()): AccountAgeBlock | null {
  if (minDays <= 0) return null;
  if (!discordCreatedAt) return { code: 'unknownAge', params: {} };
  const age = Math.floor((now.getTime() - discordCreatedAt.getTime()) / DAY);
  return age >= minDays ? null : { code: 'tooNew', params: { age, minDays, left: minDays - age } };
}

/** `accountAgeCheck` in English; the dashboard translates the code instead. */
export function accountAgeBlock(discordCreatedAt: Date | null | undefined, minDays: number, now: Date = new Date()): string | null {
  const block = accountAgeCheck(discordCreatedAt, minDays, now);
  if (!block) return null;
  if (block.code === 'unknownAge') return 'We couldn’t read your Discord account’s age. Sign out and in again.';
  const { age, left } = block.params;
  return `Your Discord account is ${age} day${age === 1 ? '' : 's'} old. To keep the free plan fair, accounts need to be ${minDays} days old to add a game. You can add yours in ${left} day${left === 1 ? '' : 's'}.`;
}

/** Whether a new user may sign up; without a cap, always. Existing users are never affected. */
export async function signupsOpen(db: Db, maxUsers: number | undefined): Promise<boolean> {
  return maxUsers === undefined || (await db.user.count()) < maxUsers;
}

/** The free plan every new workspace starts on (seeded by the migrations). */
export const FREE_PLAN_ID = 'free';

/** Better Auth's user needs a unique email; the `email` scope isn't requested. Never mailed. */
export const placeholderEmail = (discordId: string) => `${discordId}@discord.placeholder.invalid`;

export interface ProvisionResult {
  /** The workspaces the user owns or belongs to after sign-in (their first is the default). */
  workspaceIds: string[];
  /** A workspace was pre-assigned to this Discord id (`pnpm workspace claim`) and is now theirs. */
  claimed: string[];
  /** A new personal workspace was created. */
  created: string | null;
}

/**
 * Runs once a Discord account is linked to a user (first sign-in): stores the Discord id and the
 * account's creation time (the account-age guard reads it — server-owned, never request input),
 * then gives the user somewhere to land: workspaces pre-assigned to their Discord id, else a new
 * personal workspace on the free plan with them as owner. Idempotent: a user who already belongs
 * to a workspace gets nothing new.
 */
export async function provisionDiscordUser(db: Db, input: { userId: string; discordId: string }): Promise<ProvisionResult> {
  const discordCreatedAt = snowflakeTime(input.discordId);
  return db.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: input.userId },
      data: { discordId: input.discordId, discordCreatedAt },
      include: { memberships: { orderBy: { createdAt: 'asc' } } },
    });
    if (user.memberships.length > 0) {
      return { workspaceIds: user.memberships.map((m) => m.workspaceId), claimed: [], created: null };
    }

    const preAssigned = await tx.workspace.findMany({ where: { claimDiscordId: input.discordId }, orderBy: { createdAt: 'asc' } });
    if (preAssigned.length > 0) {
      for (const workspace of preAssigned) {
        await tx.membership.create({ data: { userId: user.id, workspaceId: workspace.id, role: 'owner' } });
        await tx.workspace.update({ where: { id: workspace.id }, data: { claimDiscordId: null } });
      }
      const ids = preAssigned.map((w) => w.id);
      return { workspaceIds: ids, claimed: ids, created: null };
    }

    const workspace = await tx.workspace.create({
      data: { name: `${user.name}'s workspace`, kind: 'personal', planId: FREE_PLAN_ID },
    });
    await tx.membership.create({ data: { userId: user.id, workspaceId: workspace.id, role: 'owner' } });
    return { workspaceIds: [workspace.id], claimed: [], created: workspace.id };
  });
}

/** Pre-assigns a workspace to a Discord id: that person's first sign-in makes them its owner. */
export async function claimWorkspace(db: Db, workspaceId: string, discordId: string): Promise<Workspace> {
  snowflakeTime(discordId); // validates the id
  return db.workspace.update({ where: { id: workspaceId }, data: { claimDiscordId: discordId } });
}
