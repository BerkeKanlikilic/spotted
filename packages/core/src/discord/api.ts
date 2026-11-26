// Discord REST for the dashboard: what the bot can see (servers, channels, its roles) and the servers
// a signed-in user is in (their OAuth token, `guilds` scope). @discordjs/rest queues per route and
// waits out rate limits. Faked in tests through the interfaces.
import { DiscordAPIError, REST } from '@discordjs/rest';
import type { OutgoingMessage } from './messages.js';
import type { DiscordRole, PermissionOverwrite } from './permissions.js';

export interface DiscordGuild {
  id: string;
  name: string;
  icon: string | null;
  ownerId: string;
  roles: DiscordRole[];
}

/** A text or announcement channel (types 0 and 5): the ones coverage can be posted to. */
export interface DiscordChannel {
  id: string;
  name: string;
  position: number;
  parentId: string | null;
  overwrites: PermissionOverwrite[];
}

/** A server from the user's Get Current User Guilds (their permissions exclude overwrites). */
export interface UserGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

export interface DiscordBotApi {
  botUserId(): Promise<string>;
  /** The server, or null when the bot isn't in it. */
  getGuild(guildId: string): Promise<DiscordGuild | null>;
  /** Text and announcement channels, by position. */
  listChannels(guildId: string): Promise<DiscordChannel[]>;
  /** The bot's own role ids in a server. */
  botRoleIds(guildId: string): Promise<string[]>;
  /** Servers the bot is in (up to 200). */
  guildIds(): Promise<Set<string>>;
  send(channelId: string, message: OutgoingMessage): Promise<{ messageId: string }>;
  edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<void>;
}

const TEXT_CHANNEL_TYPES = new Set([0, 5]);

interface RawGuild {
  id: string;
  name: string;
  icon: string | null;
  owner_id: string;
  roles: { id: string; permissions: string }[];
}
interface RawChannel {
  id: string;
  name: string;
  type: number;
  position: number;
  parent_id?: string | null;
  permission_overwrites?: { id: string; type: 0 | 1; allow: string; deny: string }[];
}

const notThere = (err: unknown) => err instanceof DiscordAPIError && (err.status === 403 || err.status === 404);

export function createDiscordBotApi(token: string): DiscordBotApi {
  const rest = new REST({ version: '10', timeout: 15_000 }).setToken(token);
  let me: Promise<string> | undefined;
  const botUserId = () => (me ??= (rest.get('/users/@me') as Promise<{ id: string }>).then((u) => u.id));
  return {
    botUserId,
    getGuild: async (guildId) => {
      try {
        const g = (await rest.get(`/guilds/${guildId}`)) as RawGuild;
        return { id: g.id, name: g.name, icon: g.icon, ownerId: g.owner_id, roles: g.roles.map((r) => ({ id: r.id, permissions: r.permissions })) };
      } catch (err) {
        if (notThere(err)) return null;
        throw err;
      }
    },
    listChannels: async (guildId) => {
      const channels = (await rest.get(`/guilds/${guildId}/channels`)) as RawChannel[];
      return channels
        .filter((c) => TEXT_CHANNEL_TYPES.has(c.type))
        .sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name, position: c.position, parentId: c.parent_id ?? null, overwrites: c.permission_overwrites ?? [] }));
    },
    botRoleIds: async (guildId) => {
      const member = (await rest.get(`/guilds/${guildId}/members/${await botUserId()}`)) as { roles: string[] };
      return member.roles;
    },
    guildIds: async () => new Set(((await rest.get('/users/@me/guilds')) as { id: string }[]).map((g) => g.id)),
    send: async (channelId, message) => {
      const sent = (await rest.post(`/channels/${channelId}/messages`, { body: message })) as { id: string };
      return { messageId: sent.id };
    },
    edit: async (channelId, messageId, message) => {
      await rest.patch(`/channels/${channelId}/messages/${messageId}`, { body: message });
    },
  };
}

/** The servers a user is in, from their OAuth token (`guilds` scope). */
export async function listUserGuilds(accessToken: string): Promise<UserGuild[]> {
  const rest = new REST({ version: '10', authPrefix: 'Bearer', timeout: 15_000 }).setToken(accessToken);
  const guilds = (await rest.get('/users/@me/guilds')) as { id: string; name: string; icon: string | null; owner?: boolean; permissions?: string }[];
  return guilds.map((g) => ({ id: g.id, name: g.name, icon: g.icon, owner: g.owner ?? false, permissions: g.permissions ?? '0' }));
}

/** A server's icon on Discord's CDN, if it has one. */
export function guildIconUrl(guild: { id: string; icon: string | null }): string | null {
  return guild.icon ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64` : null;
}
