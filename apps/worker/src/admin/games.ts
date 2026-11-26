import { deriveKeywords, isGenericKeyword } from '@spotted/core/matcher';
import type { GameSettings } from '@spotted/core/storage/games';
import type { GameMode } from '@spotted/core/types';

export { resolveSteamGame, type SteamGame } from '@spotted/core/steam/resolve';

/** `--keywords "a, b"` → ['a', 'b']; no flag → keywords derived from the name. */
export function keywordsFor(name: string, flag: string | undefined): string[] {
  if (flag === undefined) return deriveKeywords(name);
  const keywords = flag
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  if (keywords.length === 0) throw new Error('--keywords is empty; pass e.g. --keywords "game name, gamename"');
  return keywords;
}

/** Generic-name guard: one line per keyword that is a single common word. */
export function genericWarnings(keywords: readonly string[]): string[] {
  return keywords
    .filter(isGenericKeyword)
    .map(
      (k) =>
        `"${k}" is a common word: title matches on it always go to moderation and never auto-approve. ` +
        'Add a 2+ word alias people actually use, e.g. pnpm game alias add <id> "<name> game".',
    );
}

const CHANNEL_FLAGS = {
  moderation: 'moderationChannelId',
  streams: 'streamChannelId',
  videos: 'videoChannelId',
  fallback: 'fallbackChannelId',
} as const;

/** `game channels` / `game set` flags → settings. Channel ids are Discord snowflakes; "none" clears. */
export function parseSettings(command: 'channels' | 'set', flags: Record<string, string | boolean | undefined>): GameSettings {
  const settings: GameSettings = {};
  if (command === 'channels') {
    for (const [flag, field] of Object.entries(CHANNEL_FLAGS)) {
      const value = flags[flag];
      if (typeof value !== 'string') continue;
      if (value === 'none') settings[field] = null;
      else if (/^\d{17,20}$/.test(value)) settings[field] = value;
      else throw new Error(`--${flag} must be a Discord channel id (17–20 digits) or "none", got "${value}"`);
    }
    return settings;
  }
  if (typeof flags.mode === 'string') settings.mode = parseMode(flags.mode);
  const min = flags['min-viewers'];
  if (typeof min === 'string') settings.minViewers = Number(min);
  const auto = flags['auto-approve-category'];
  if (typeof auto === 'string') {
    if (auto !== 'on' && auto !== 'off') throw new Error('--auto-approve-category must be on or off');
    settings.autoApproveCategoryMatches = auto === 'on';
  }
  return settings;
}

export function parseMode(flag: string | undefined): GameMode {
  if (flag === undefined || flag === 'observe') return 'observe';
  if (flag === 'alert') return 'alert';
  throw new Error(`--mode must be "alert" or "observe", got "${flag}"`);
}
