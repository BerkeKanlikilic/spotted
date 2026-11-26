import { describe, expect, it } from 'vitest';
import { ConfigError, loadEnv } from '../src/config/env.js';

const WEBHOOK = 'https://discord.com/api/webhooks/123/abc-DEF_token';

describe('loadEnv', () => {
  it('applies defaults and treats blank values as unset', () => {
    const env = loadEnv({ DISCORD_WEBHOOK_URL: WEBHOOK, TWITCH_CLIENT_ID: '', POLL_INTERVAL_SECONDS: ' ' });
    expect(env.TWITCH_CLIENT_ID).toBeUndefined();
    expect(env).toMatchObject({
      DATABASE_URL: 'postgresql://spotted:spotted@localhost:5432/spotted', // docker-compose
      POLL_INTERVAL_SECONDS: 90,
      // Twitch "Games + Demos" measured at ~400 streams / 5 pages off-peak; 15 leaves room for peak hours.
      FALLBACK_PAGE_CAP: 15,
      ENABLED_PROVIDERS: ['twitch', 'kick'],
      TWITCH_FALLBACK_CATEGORIES: ['Games + Demos'],
      // Kick has its own "Games + Demos" (#242, confirmed via the official v2 API).
      KICK_FALLBACK_CATEGORIES: ['Games + Demos'],
      LOG_LEVEL: 'info',
    });
  });

  it('parses comma lists and numbers', () => {
    const env = loadEnv({
      DISCORD_WEBHOOK_URL: WEBHOOK,
      ENABLED_PROVIDERS: ' twitch ',
      POLL_INTERVAL_SECONDS: '120',
      TWITCH_FALLBACK_CATEGORIES: 'Games + Demos, Retro',
    });
    expect(env.ENABLED_PROVIDERS).toEqual(['twitch']);
    expect(env.POLL_INTERVAL_SECONDS).toBe(120);
    expect(env.TWITCH_FALLBACK_CATEGORIES).toEqual(['Games + Demos', 'Retro']);
  });

  it('fails fast with readable messages and never echoes secret values', () => {
    const run = () =>
      loadEnv({ DISCORD_WEBHOOK_URL: 'https://example.com/hook?token=supersecret', ENABLED_PROVIDERS: 'twitch,youtube' });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/DISCORD_WEBHOOK_URL/);
    expect(run).toThrow(/ENABLED_PROVIDERS/);
    expect(run).not.toThrow(/supersecret/);
  });

  it('requires a Postgres connection string', () => {
    expect(() => loadEnv({ DISCORD_WEBHOOK_URL: WEBHOOK, DATABASE_URL: 'file:./dev.db' })).toThrow(/postgresql:\/\//);
    const env = loadEnv({ DISCORD_WEBHOOK_URL: WEBHOOK, DATABASE_URL: 'postgres://u:p@postgres.railway.internal:5432/railway' });
    expect(env.DATABASE_URL).toContain('railway.internal');
  });

  it('requires the Discord webhook', () => {
    expect(() => loadEnv({})).toThrow(/DISCORD_WEBHOOK_URL is required/);
  });
});
