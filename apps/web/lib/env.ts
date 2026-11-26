import 'server-only';
import { z } from 'zod';

// Read on first use, not at import: `next build` imports route modules without the runtime secrets.
const EnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\//, 'DATABASE_URL must be a postgresql:// connection string')
    .default('postgresql://spotted:spotted@localhost:5432/spotted'),
  // Signs session cookies and encrypts the stored Discord tokens. `openssl rand -base64 32`.
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  // The dashboard's public URL (Discord redirects back to <url>/api/auth/callback/discord).
  BETTER_AUTH_URL: z.url().default('http://localhost:3000'),
  // The Discord application (the same one as the bot): OAuth2 → Client ID / Client Secret.
  DISCORD_CLIENT_ID: z.string().min(1, 'DISCORD_CLIENT_ID is required (Discord developer portal → OAuth2)'),
  DISCORD_CLIENT_SECRET: z.string().min(1, 'DISCORD_CLIENT_SECRET is required (Discord developer portal → OAuth2)'),
  // The same bot as the worker: onboarding checks servers/channels and posts the test alert with it.
  DISCORD_BOT_TOKEN: z.string().optional(),
  // Send the user back here after adding the bot (register <url>/onboarding/discord/callback in the
  // developer portal → OAuth2 → Redirects). "off" = no redirect; the wizard's "Check again" does it.
  DISCORD_INVITE_REDIRECT: z.enum(['on', 'off']).default('on'),
  // Abuse guards: how old a Discord account must be to add a game (0 = off), and the most users
  // allowed to sign up; unset = no cap, the safety valve for an unexpected rush.
  MIN_ACCOUNT_AGE_DAYS: z.coerce.number().int().min(0).default(30),
  MAX_USERS: z.coerce.number().int().min(0).optional(),
  // Category readiness (Twitch + IGDB use the Twitch app; Kick). Missing = that check shows "unknown".
  TWITCH_CLIENT_ID: z.string().optional(),
  TWITCH_CLIENT_SECRET: z.string().optional(),
  KICK_CLIENT_ID: z.string().optional(),
  KICK_CLIENT_SECRET: z.string().optional(),
});

export type WebEnv = z.infer<typeof EnvSchema>;

let cached: WebEnv | undefined;

/** Validated config; blank values count as unset. Never echoes values (secrets). */
export function webEnv(): WebEnv {
  if (cached) return cached;
  const present = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const result = EnvSchema.safeParse(present);
  if (!result.success) {
    throw new Error(`Invalid web configuration:\n${result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  cached = result.data;
  return cached;
}
