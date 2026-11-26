import 'server-only';
import { headers } from 'next/headers';
import { createDiscordBotApi, listUserGuilds, type DiscordBotApi, type UserGuild } from '@spotted/core/discord/api';
import { auth } from './auth';
import { db } from './db';
import { webEnv } from './env';

const g = globalThis as unknown as { cwBot?: DiscordBotApi };

/** The bot's REST API, or null when DISCORD_BOT_TOKEN isn't configured. */
export function discordBot(): DiscordBotApi | null {
  const token = webEnv().DISCORD_BOT_TOKEN;
  if (!token) return null;
  g.cwBot ??= createDiscordBotApi(token);
  return g.cwBot;
}

/** The servers the signed-in user is in, read with their own Discord token (refreshed if expired). */
export async function signedInUserGuilds(userId: string): Promise<UserGuild[]> {
  const account = await db().account.findFirst({ where: { userId, providerId: 'discord' }, select: { id: true } });
  if (!account) throw new Error('No Discord account linked; sign out and in again.');
  const { accessToken } = await auth().api.getAccessToken({ body: { accountId: account.id }, headers: await headers() });
  return listUserGuilds(accessToken);
}
