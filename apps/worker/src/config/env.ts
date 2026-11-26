import { z } from 'zod';
import './load-env.js';

const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',').map((part) => part.trim()).filter(Boolean) : v),
    z.array(item),
  );

const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

const EnvSchema = z.object({
  TWITCH_CLIENT_ID: z.string().optional(),
  TWITCH_CLIENT_SECRET: z.string().optional(),
  KICK_CLIENT_ID: z.string().optional(),
  KICK_CLIENT_SECRET: z.string().optional(),

  DISCORD_WEBHOOK_URL: z
    .string({ error: 'DISCORD_WEBHOOK_URL is required (see .env.example)' })
    .regex(DISCORD_WEBHOOK_RE, 'DISCORD_WEBHOOK_URL must be a Discord webhook URL'),
  // The bot posts coverage (moderation queue, shares) and receives the buttons. Optional: without
  // it coverage is still recorded, and posted once it is set.
  DISCORD_BOT_TOKEN: z.string().optional(),

  // YouTube Data API v3 key (one Google Cloud project, key restricted to that API). Blank = no YouTube.
  YOUTUBE_API_KEY: z.string().optional(),
  // search.list calls per Pacific-Time day we allow ourselves; Google's free limit is 100.
  YOUTUBE_SEARCHES_PER_DAY: z.coerce.number().int().min(0).max(100).default(90),
  // Other units per day (videos.list = 1); Google's free limit is 10,000.
  YOUTUBE_UNITS_PER_DAY: z.coerce.number().int().min(0).max(10_000).default(9_000),
  // Minutes between two reads of a watched channel's RSS feed (no quota).
  YOUTUBE_FEED_MINUTES: z.coerce.number().int().min(15).default(90),
  // How often each game is checked for Twitch clips, and the most Twitch requests clips may use per cycle.
  CLIP_INTERVAL_HOURS: z.coerce.number().min(1).default(4),
  CLIP_REQUESTS_PER_CYCLE: z.coerce.number().int().min(0).default(20),

  // Default = the docker-compose database. On Railway use the *private* URL (…railway.internal).
  DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\//, 'DATABASE_URL must be a postgresql:// connection string')
    .default('postgresql://spotted:spotted@localhost:5432/spotted'),
  POLL_INTERVAL_SECONDS: z.coerce.number().int().min(30).default(90),
  // Twitch "Games + Demos" is ~400 streams / 5 pages off-peak (2026-10-16); 15 covers peak hours.
  FALLBACK_PAGE_CAP: z.coerce.number().int().min(1).max(50).default(15),
  ENABLED_PROVIDERS: csv(z.enum(['twitch', 'kick'])).default(['twitch', 'kick']),
  TWITCH_FALLBACK_CATEGORIES: csv(z.string()).default(['Games + Demos']),
  // Kick's equivalent is also named "Games + Demos" (#242, via the official v2 categories API).
  KICK_FALLBACK_CATEGORIES: csv(z.string()).default(['Games + Demos']),
  // Hours between Discord heartbeat messages; 0 turns them off (e.g. locally behind a blocked Discord).
  HEARTBEAT_HOURS: z.coerce.number().min(0).default(24),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export type Env = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Parses config from `source`. Blank values count as unset. Never echoes values (secrets). */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const result = EnvSchema.safeParse(present);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${issues.join('\n')}`);
  }
  return result.data;
}

/** DATABASE_URL alone, validated — for admin scripts that need no Discord/provider config. */
export function loadDatabaseUrl(source: Record<string, string | undefined> = process.env): string {
  const value = source.DATABASE_URL?.trim() || undefined;
  const result = EnvSchema.shape.DATABASE_URL.safeParse(value);
  if (!result.success) throw new ConfigError(`Invalid configuration:\n  - DATABASE_URL: ${result.error.issues[0]?.message}`);
  return result.data;
}

let cached: Env | undefined;
export function getEnv(): Env {
  cached ??= loadEnv();
  return cached;
}
