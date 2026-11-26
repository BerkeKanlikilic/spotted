import { errorMessage } from '../lib/errors.js';
import { normalize } from '../matcher.js';
import type { Platform } from '../types.js';
import type { Category } from '../platforms/category.js';
import type { TwitchCatalog } from '../platforms/twitch-catalog.js';
import type { IgdbApi, IgdbGame } from './igdb.js';

/** Where a game gets each category from, and the official way to get one (checked 2026-10-17). */
export const HOW_TO = {
  igdb: 'https://www.igdb.com/games/new',
  twitch: 'https://help.twitch.tv/s/article/adding-a-game-and-box-art-to-the-directory',
  kick: 'https://help.kick.com/en/articles/7127818-how-to-request-a-new-category-or-game',
  kickEmail: 'support@kick.com',
} as const;

export interface ReadinessApis {
  twitch?: TwitchCatalog;
  igdb?: IgdbApi;
  kick?: { getCategoriesByName(names: string[]): Promise<Map<string, Category | null>> };
}

export interface ReadinessGame {
  name: string;
  steamAppId: number | null;
  igdbId: number | null;
  twitchCategoryId: string | null;
  kickCategoryId: string | null;
}

export type Check<T> =
  | ({ status: 'found' } & T)
  | { status: 'missing' }
  /** Not checked: no credentials for that API, no Steam app id, or the lookup failed. */
  | { status: 'unknown'; reason: string };

export interface Readiness {
  igdb: Check<IgdbGame>;
  twitch: Check<{ id: string; name: string; via: 'known' | 'igdb' | 'name' }>;
  kick: Check<{ id: string; name: string }>;
}

const unknown = (reason: string) => ({ status: 'unknown', reason }) as const;

async function attempt<T>(fn: () => Promise<Check<T>>): Promise<Check<T>> {
  try {
    return await fn();
  } catch (err) {
    return unknown(errorMessage(err));
  }
}

/**
 * Looks the game up on IGDB (by Steam app id), Twitch (known id, else by IGDB id, else by exact
 * name) and Kick (by name). Never throws: a failed lookup is `unknown` with the reason.
 */
export async function checkReadiness(game: ReadinessGame, apis: ReadinessApis): Promise<Readiness> {
  const { twitch, igdb, kick } = apis;

  const igdbCheck = await attempt<IgdbGame>(async () => {
    if (!igdb) return unknown('no Twitch credentials (IGDB uses the Twitch app)');
    if (game.steamAppId === null) return unknown('the game has no Steam app id');
    const found = await igdb.gameBySteamAppId(game.steamAppId);
    return found ? { status: 'found', ...found } : { status: 'missing' };
  });
  const igdbId = igdbCheck.status === 'found' ? igdbCheck.id : game.igdbId;

  const twitchCheck = await attempt<{ id: string; name: string; via: 'known' | 'igdb' | 'name' }>(async () => {
    if (!twitch) return unknown('no Twitch credentials');
    if (game.twitchCategoryId) {
      // The category is ours already: a failed lookup only costs its display name.
      const [known] = await twitch.byIds([game.twitchCategoryId]).catch(() => []);
      return { status: 'found', id: game.twitchCategoryId, name: known?.name ?? game.name, via: 'known' };
    }
    if (igdbId !== null) {
      const [byIgdb] = await twitch.byIgdbIds([String(igdbId)]);
      if (byIgdb) return { status: 'found', id: byIgdb.id, name: byIgdb.name, via: 'igdb' };
    }
    const wanted = normalize(game.name);
    const byName = (await twitch.byNames([game.name])).find((g) => normalize(g.name) === wanted);
    return byName ? { status: 'found', id: byName.id, name: byName.name, via: 'name' } : { status: 'missing' };
  });

  const kickCheck = await attempt<{ id: string; name: string }>(async () => {
    if (game.kickCategoryId) return { status: 'found', id: game.kickCategoryId, name: game.name };
    if (!kick) return unknown('no Kick credentials');
    const found = (await kick.getCategoriesByName([game.name])).get(game.name);
    return found ? { status: 'found', id: found.id, name: found.name } : { status: 'missing' };
  });

  return { igdb: igdbCheck, twitch: twitchCheck, kick: kickCheck };
}

/** Category ids a readiness check found, per platform (for saving). */
export function foundCategories(r: Readiness): Partial<Record<Platform, string>> {
  return {
    ...(r.twitch.status === 'found' && { twitch: r.twitch.id }),
    ...(r.kick.status === 'found' && { kick: r.kick.id }),
  };
}

/** Plain-language result and what to do next, one line per item. */
export function describeReadiness(game: ReadinessGame, r: Readiness): string[] {
  const lines = [`${game.name}${game.steamAppId ? ` (Steam ${game.steamAppId})` : ''}`, ''];
  const next: string[] = [];

  if (r.igdb.status === 'found') lines.push(`✅ IGDB: listed as "${r.igdb.name}" — ${r.igdb.url}`);
  else if (r.igdb.status === 'missing') {
    lines.push('❌ IGDB: not listed. Twitch creates its categories from IGDB, so this comes first.');
    next.push(
      `IGDB: sign in at igdb.com with your Twitch account, then Games → Add Game (${HOW_TO.igdb}). Fill in the ` +
        'name exactly as on Steam, release date, platforms, the Steam store link, a cover and a summary. ' +
        'A moderator reviews it (often a day, sometimes weeks; a verified developer account is reviewed sooner).',
    );
  } else lines.push(`❔ IGDB: not checked (${r.igdb.reason})`);

  if (r.twitch.status === 'found') {
    const via = { known: '', igdb: ' (found by its IGDB id)', name: ' (found by name)' }[r.twitch.via];
    lines.push(`✅ Twitch: category "${r.twitch.name}" (${r.twitch.id})${via} — every stream in it is tracked, whatever its title.`);
  } else if (r.twitch.status === 'missing') {
    lines.push('❌ Twitch: no category yet — streams are found only when the title names the game (Games + Demos).');
    next.push(
      r.igdb.status === 'found'
        ? 'Twitch: the IGDB entry exists, so the category should appear after Twitch syncs from IGDB (usually days). ' +
            `If it hasn't after ~2 weeks, check the IGDB entry is approved, not pending (${HOW_TO.twitch}).`
        : `Twitch: there is no direct request — the category appears once the game is on IGDB (${HOW_TO.twitch}).`,
    );
  } else lines.push(`❔ Twitch: not checked (${r.twitch.reason})`);

  if (r.kick.status === 'found') lines.push(`✅ Kick: category "${r.kick.name}" (${r.kick.id})`);
  else if (r.kick.status === 'missing') {
    lines.push('❌ Kick: no category yet — streams are found only by title (Games + Demos).');
    next.push(`Kick: email ${HOW_TO.kickEmail} with the game's name and ask for a category (${HOW_TO.kick}).`);
  } else lines.push(`❔ Kick: not checked (${r.kick.reason})`);

  const complete = r.twitch.status === 'found' && r.kick.status === 'found';
  lines.push('', complete ? 'Tracking is complete: the game has its own category on both platforms.' : 'Next steps:');
  if (!complete) lines.push(...(next.length > 0 ? next.map((n) => `- ${n}`) : ['- Re-run once the unchecked lookups work.']));
  lines.push('', 'The worker re-checks games with a missing category daily and switches to category tracking by itself.');
  return lines;
}
