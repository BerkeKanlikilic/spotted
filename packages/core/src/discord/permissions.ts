// Discord permission math (discord.com/developers/docs/topics/permissions, read 2026-10-19): base
// permissions from @everyone + the member's roles (ADMINISTRATOR or ownership = everything), then the
// channel's overwrites: @everyone, the member's roles together, the member itself.

export const PERMISSION = {
  ADMINISTRATOR: 1n << 3n,
  MANAGE_GUILD: 1n << 5n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  EMBED_LINKS: 1n << 14n,
} as const;

/**
 * What the bot asks for when invited: read the channels it is given, post, and post embeds. Editing
 * its own messages (moderation results) and answering button clicks need nothing more.
 */
export const BOT_PERMISSIONS = PERMISSION.VIEW_CHANNEL | PERMISSION.SEND_MESSAGES | PERMISSION.EMBED_LINKS;

const ALL = (1n << 64n) - 1n;

export interface DiscordRole {
  id: string;
  permissions: string;
}

export interface PermissionOverwrite {
  id: string;
  type: 0 | 1; // 0 role, 1 member
  allow: string;
  deny: string;
}

export interface GuildContext {
  guildId: string; // also the @everyone role's id
  ownerId: string;
  roles: readonly DiscordRole[];
}

export interface MemberContext {
  userId: string;
  roleIds: readonly string[];
}

/** A member's guild-wide permissions (before channel overwrites). */
export function basePermissions(guild: GuildContext, member: MemberContext): bigint {
  if (member.userId === guild.ownerId) return ALL;
  const byId = new Map(guild.roles.map((r) => [r.id, BigInt(r.permissions)]));
  let permissions = byId.get(guild.guildId) ?? 0n;
  for (const roleId of member.roleIds) permissions |= byId.get(roleId) ?? 0n;
  return permissions & PERMISSION.ADMINISTRATOR ? ALL : permissions;
}

/** A member's permissions in one channel. */
export function channelPermissions(
  guild: GuildContext,
  member: MemberContext,
  overwrites: readonly PermissionOverwrite[],
): bigint {
  let permissions = basePermissions(guild, member);
  if (permissions === ALL) return ALL;
  const everyone = overwrites.find((o) => o.id === guild.guildId);
  if (everyone) permissions = (permissions & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const o of overwrites) {
    if (o.type === 0 && o.id !== guild.guildId && member.roleIds.includes(o.id)) {
      allow |= BigInt(o.allow);
      deny |= BigInt(o.deny);
    }
  }
  permissions = (permissions & ~deny) | allow;
  const own = overwrites.find((o) => o.type === 1 && o.id === member.userId);
  if (own) permissions = (permissions & ~BigInt(own.deny)) | BigInt(own.allow);
  return permissions;
}

const NAMES: [bigint, string][] = [
  [PERMISSION.VIEW_CHANNEL, 'View Channel'],
  [PERMISSION.SEND_MESSAGES, 'Send Messages'],
  [PERMISSION.EMBED_LINKS, 'Embed Links'],
];

/** The posting permissions missing in a channel (View Channel missing hides the rest). */
export function missingToPost(permissions: bigint): string[] {
  if (!(permissions & PERMISSION.VIEW_CHANNEL)) return ['View Channel'];
  return NAMES.filter(([bit]) => !(permissions & bit)).map(([, name]) => name);
}

/** @everyone can't see the channel: only people (and roles) let in explicitly can, e.g. a moderators' room. */
export function isPrivateChannel(guildId: string, overwrites: readonly PermissionOverwrite[]): boolean {
  const everyone = overwrites.find((o) => o.id === guildId);
  return everyone !== undefined && (BigInt(everyone.deny) & PERMISSION.VIEW_CHANNEL) !== 0n;
}

/** Owners, administrators and members with Manage Server may add a bot (Get Current User Guilds' fields). */
export function canManageGuild(guild: { owner?: boolean; permissions?: string }): boolean {
  if (guild.owner) return true;
  const permissions = BigInt(guild.permissions ?? '0');
  return (permissions & (PERMISSION.ADMINISTRATOR | PERMISSION.MANAGE_GUILD)) !== 0n;
}
