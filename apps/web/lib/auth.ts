import 'server-only';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { placeholderEmail, provisionDiscordUser, signupsOpen } from '@spotted/core/storage/users';
import { db } from './db';
import { webEnv } from './env';

/** Discord scopes: who you are, and which servers you're in (to pick one the bot can join). Nothing else. */
export const DISCORD_SCOPES = ['identify', 'guilds'];

function createAuth() {
  const env = webEnv();
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: prismaAdapter(db(), { provider: 'postgresql' }),
    emailAndPassword: { enabled: false }, // Discord is the only sign-in
    user: {
      fields: { image: 'avatar' },
      additionalFields: {
        username: { type: 'string', required: false }, // Discord handle, from the profile
        // Server-owned: set from the linked Discord account (provisionDiscordUser), never from input.
        discordId: { type: 'string', required: false, input: false },
        discordCreatedAt: { type: 'date', required: false, input: false },
      },
    },
    account: {
      encryptOAuthTokens: true, // the Discord tokens can list the user's servers
      accountLinking: { enabled: false },
    },
    socialProviders: {
      discord: {
        clientId: env.DISCORD_CLIENT_ID,
        clientSecret: env.DISCORD_CLIENT_SECRET,
        disableDefaultScope: true, // the default adds `email`
        scope: DISCORD_SCOPES,
        mapProfileToUser: (profile) => ({
          email: placeholderEmail(profile.id),
          emailVerified: false,
          username: profile.username,
        }),
      },
    },
    databaseHooks: {
      user: {
        create: {
          // The cap only stops new users: `false` cancels the sign-up.
          before: async () => ((await signupsOpen(db(), env.MAX_USERS)) ? undefined : false),
        },
      },
      account: {
        create: {
          // First sign-in: store the Discord id + account age, then a workspace to land in.
          after: async (account) => {
            if (account.providerId !== 'discord') return;
            await provisionDiscordUser(db(), { userId: account.userId, discordId: account.accountId });
          },
        },
      },
    },
    plugins: [nextCookies()], // keep last: sets cookies from server actions
  });
}

export type Auth = ReturnType<typeof createAuth>;

const g = globalThis as unknown as { cwAuth?: Auth };

/** The Better Auth instance, created on first use (the env is read at request time, not at build). */
export function auth(): Auth {
  g.cwAuth ??= createAuth();
  return g.cwAuth;
}
