import { describe, expect, it } from 'vitest';
import { botInviteUrl, signInviteState, verifyInviteState } from '../src/discord/invite.js';
import {
  BOT_PERMISSIONS,
  canManageGuild,
  channelPermissions,
  isPrivateChannel,
  missingToPost,
  PERMISSION,
} from '../src/discord/permissions.js';
import { parseSteamAppRef, suggestMatching } from '../src/steam/resolve.js';

const P = PERMISSION;
const str = (bits: bigint) => bits.toString();
const GUILD = 'g1';
const guild = (everyone: bigint, roles: { id: string; permissions: bigint }[] = []) => ({
  guildId: GUILD,
  ownerId: 'owner',
  roles: [{ id: GUILD, permissions: str(everyone) }, ...roles.map((r) => ({ id: r.id, permissions: str(r.permissions) }))],
});
const bot = (roleIds: string[] = []) => ({ userId: 'bot', roleIds });

describe('channel permissions (Discord algorithm)', () => {
  it('asks for exactly View Channel, Send Messages and Embed Links', () => {
    expect(BOT_PERMISSIONS).toBe(19456n);
  });

  it('applies @everyone, role and member overwrites in that order', () => {
    const g = guild(P.VIEW_CHANNEL | P.SEND_MESSAGES, [{ id: 'botrole', permissions: P.EMBED_LINKS }]);
    expect(missingToPost(channelPermissions(g, bot(['botrole']), []))).toEqual([]);
    // A private channel: @everyone can't view; the bot's role is let in, but its member overwrite denies embeds.
    const overwrites = [
      { id: GUILD, type: 0, allow: '0', deny: str(P.VIEW_CHANNEL) },
      { id: 'botrole', type: 0, allow: str(P.VIEW_CHANNEL), deny: '0' },
      { id: 'bot', type: 1, allow: '0', deny: str(P.EMBED_LINKS) },
    ] as const;
    expect(missingToPost(channelPermissions(g, bot(['botrole']), overwrites))).toEqual(['Embed Links']);
    expect(isPrivateChannel(GUILD, overwrites)).toBe(true);
    expect(missingToPost(channelPermissions(g, bot([]), overwrites))).toEqual(['View Channel']);
  });

  it('gives administrators and the owner everything, overwrites or not', () => {
    const deniedAll = [{ id: GUILD, type: 0 as const, allow: '0', deny: str(P.VIEW_CHANNEL | P.SEND_MESSAGES) }];
    expect(missingToPost(channelPermissions(guild(0n, [{ id: 'admin', permissions: P.ADMINISTRATOR }]), bot(['admin']), deniedAll))).toEqual([]);
    expect(missingToPost(channelPermissions(guild(0n), { userId: 'owner', roleIds: [] }, deniedAll))).toEqual([]);
  });

  it('lets owners, administrators and Manage Server members add a bot', () => {
    expect(canManageGuild({ owner: true, permissions: '0' })).toBe(true);
    expect(canManageGuild({ permissions: str(P.MANAGE_GUILD) })).toBe(true);
    expect(canManageGuild({ permissions: str(P.ADMINISTRATOR) })).toBe(true);
    expect(canManageGuild({ permissions: str(P.SEND_MESSAGES | P.VIEW_CHANNEL) })).toBe(false);
  });
});

describe('bot invite', () => {
  const secret = 'x'.repeat(32);
  const state = { workspaceId: 'ws', userId: 'u', guildId: '1290000000000000001' };

  it('signs a state only this server can read back, for 30 minutes', () => {
    const token = signInviteState(state, secret, 1_000);
    expect(verifyInviteState(token, secret, 2_000)).toMatchObject(state);
    expect(verifyInviteState(token, secret, 1_000 + 31 * 60_000)).toBeNull(); // expired
    expect(verifyInviteState(token, 'y'.repeat(32), 2_000)).toBeNull(); // another secret
    const [payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...state, workspaceId: 'other', expiresAt: 9e15 })).toString('base64url');
    expect(verifyInviteState(`${forged}.${signature}`, secret, 2_000)).toBeNull();
    expect(verifyInviteState(`${payload}`, secret, 2_000)).toBeNull();
  });

  it('preselects the server and asks only for the minimal permissions', () => {
    const url = new URL(botInviteUrl({ clientId: 'app', guildId: '42', state: 's', redirectUri: 'https://x/cb' }));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'app',
      scope: 'bot',
      permissions: '19456',
      guild_id: '42',
      disable_guild_select: 'true',
      redirect_uri: 'https://x/cb',
      response_type: 'code',
      state: 's',
    });
  });
});

describe('Steam app from what a developer pastes', () => {
  it('reads store, community and short links, or a bare id', () => {
    expect(parseSteamAppRef('https://store.steampowered.com/app/4915690/Next_Station_is/')).toBe(4915690);
    expect(parseSteamAppRef('store.steampowered.com/app/4915690')).toBe(4915690);
    expect(parseSteamAppRef('https://steamcommunity.com/app/3527290')).toBe(3527290);
    expect(parseSteamAppRef('https://s.team/a/1966720')).toBe(1966720);
    expect(parseSteamAppRef(' 4915690 ')).toBe(4915690);
    expect(parseSteamAppRef('Next Station is')).toBeNull();
    expect(parseSteamAppRef('0')).toBeNull();
  });

  it('suggests name keywords, and an alias when the name is a common word', () => {
    expect(suggestMatching('Next Station is...')).toEqual({ keywords: ['Next Station is...'], aliases: [], generic: [] });
    expect(suggestMatching('PEAK')).toEqual({ keywords: ['PEAK'], aliases: ['PEAK game'], generic: ['PEAK'] });
  });
});
