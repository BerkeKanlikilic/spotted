// What a self-serve user may add to a game's matching lists. The plan's game limit means little if
// another game's name can go in as a keyword: keywords must come from the game's own name, aliases
// must not be common words or another game's name. Only words being added are checked, so a list
// saved before stays valid; the CLI (admin) goes around this, the plan's list sizes it doesn't.
import type { Db } from '@spotted/db';
import { deriveKeywords, isGenericKeyword, normalize } from '../matcher.js';
import type { TwitchCatalog } from '../platforms/twitch-catalog.js';
import { WordRuleError } from './games.js';

/** The game's name, a part of it, or its words joined (`nextstationis`). */
export function fitsGameName(keyword: string, gameName: string): boolean {
  const key = normalize(keyword);
  if (deriveKeywords(gameName).some((k) => normalize(k) === key)) return true;
  const words = normalize(gameName).split(' ');
  if (key.split(' ').every((w) => words.includes(w)) && !isGenericKeyword(keyword)) return true;
  return words.some((_, start) => words.slice(start).some((__, i) => i > 0 && words.slice(start, start + i + 1).join('') === key));
}

const titleCase = (s: string) => s.replace(/\p{L}+/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1));

/** The other game a phrase names, from our games and Twitch's categories (exact names); null if none. */
async function otherGame(db: Db, gameName: string, phrases: readonly string[], catalog?: Pick<TwitchCatalog, 'byNames'>) {
  const wanted = new Map(phrases.map((p) => [normalize(p), p]));
  const own = normalize(gameName);
  const named = (names: string[]) => {
    for (const name of names) {
      const phrase = wanted.get(normalize(name));
      if (phrase !== undefined && normalize(name) !== own) return { phrase, name };
    }
    return null;
  };
  const known = named((await db.game.findMany({ select: { name: true } })).map((g) => g.name));
  if (known || !catalog || phrases.length === 0) return known;
  // Helix wants the exact name: a lookup failure only loses this check, not the user's save.
  const found = await catalog.byNames([...new Set(phrases.flatMap((p) => [p, titleCase(p)]))]).catch(() => []);
  return named(found.map((g) => g.name));
}

/** Throws WordRuleError with a message for the user when an added word breaks the rules. */
export async function assertNewWords(
  db: Db,
  gameName: string,
  added: { keywords?: readonly string[]; aliases?: readonly string[] },
  catalog?: Pick<TwitchCatalog, 'byNames'>,
): Promise<void> {
  const { keywords = [], aliases = [] } = added;
  const stray = keywords.find((k) => !fitsGameName(k, gameName));
  if (stray !== undefined) throw new WordRuleError(`“${stray}” isn’t part of your game’s name. Keywords come from the name; nicknames and translations go in aliases.`, 'notInName', { word: stray });
  const common = aliases.find(isGenericKeyword);
  if (common !== undefined) {
    const example = `${common} ${normalize(gameName).split(' ')[0]}`;
    throw new WordRuleError(`“${common}” is too common to match on by itself. Use a longer phrase, like “${example}”.`, 'tooCommon', { word: common, example });
  }
  const other = await otherGame(db, gameName, [...keywords, ...aliases], catalog);
  if (other) throw new WordRuleError(`“${other.phrase}” is another game (${other.name}). A workspace’s plan covers its own games only.`, 'otherGame', { word: other.phrase, game: other.name });
}
