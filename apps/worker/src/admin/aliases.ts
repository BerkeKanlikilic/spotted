import { isCommonWord } from '@spotted/core/common-words';
import { gameMatcher, isGenericKeyword, normalize } from '@spotted/core/matcher';

export interface AliasGame {
  id: string;
  name: string;
  steamAppId: number | null;
  keywords: string[];
  aliases: string[];
  rejectWords: string[];
}

/** A category sighting: ground truth that the stream is of `gameId`. */
export interface AliasSighting {
  gameId: string;
  creatorId: string;
  titles: string[];
}

export interface AliasSuggestion {
  game: string;
  steamAppId: number | null;
  kind: 'alias';
  value: string;
  /** Distinct creators whose missed category streams it would catch. */
  creators: number;
  streams: number;
  /** Streams in *other* tracked games' categories it would match (known false positives). */
  falsePositives: number;
  source: 'mined' | 'acronym' | 'no-article';
  example: string;
}

export const ALIAS_COLUMNS = ['game', 'steamAppId', 'kind', 'value', 'creators', 'streams', 'falsePositives', 'source', 'example'] as const;

export interface AliasOptions {
  /** A mined phrase must appear in missed streams of at least this many distinct creators. */
  minCreators?: number;
  /** Share of a candidate's matches that are this game's streams. */
  minPrecision?: number;
  perGame?: number;
}

const MAX_NGRAM = 3;

/**
 * Alias candidates from history: phrases that recur in a game's category streams the current
 * matcher misses (counted by distinct creators, so one streamer's repeated title counts once), plus
 * the name's acronym and the name without a leading article. Each is scored against every other
 * tracked game's category streams — those are known not to be this game, so a match there is a
 * false positive. Output is for review; nothing is applied.
 */
export function suggestAliases(
  games: readonly AliasGame[],
  sightings: readonly AliasSighting[],
  options: AliasOptions = {},
): AliasSuggestion[] {
  const minCreators = options.minCreators ?? 3;
  const minPrecision = options.minPrecision ?? 0.8;
  const perGame = options.perGame ?? 5;

  const rows = sightings.map((s) => ({ ...s, normalized: s.titles.map(normalize) }));
  const suggestions: AliasSuggestion[] = [];

  for (const game of games) {
    const matches = gameMatcher(game);
    const mine = rows.filter((r) => r.gameId === game.id);
    const missed = mine.filter((r) => !r.normalized.some((t) => matches(t) !== null));
    if (missed.length === 0) continue;
    const others = rows.filter((r) => r.gameId !== game.id);

    const candidates = new Map<string, AliasSuggestion['source']>();
    for (const [phrase, creators] of minePhrases(missed)) {
      if (creators.size >= minCreators && isDistinctive(phrase)) candidates.set(phrase, 'mined');
    }
    for (const [phrase, source] of nameVariants(game.name)) if (!candidates.has(phrase)) candidates.set(phrase, source);

    const known = new Set([...game.keywords, ...game.aliases].map(normalize));
    const scored: AliasSuggestion[] = [];
    for (const [value, source] of candidates) {
      if (known.has(value)) continue;
      const m = gameMatcher({ keywords: [value] });
      const hits = missed.filter((r) => r.normalized.some((t) => m(t) !== null));
      const creators = new Set(hits.map((r) => r.creatorId)).size;
      if (creators < (source === 'mined' ? minCreators : 2)) continue;
      const falsePositives = others.filter((r) => r.normalized.some((t) => m(t) !== null)).length;
      if (hits.length / (hits.length + falsePositives) < minPrecision) continue;
      scored.push({
        game: game.name,
        steamAppId: game.steamAppId,
        kind: 'alias',
        value,
        creators,
        streams: hits.length,
        falsePositives,
        source,
        example: hits[0]!.titles[0]!,
      });
    }
    suggestions.push(...dropSubsumed(scored).sort((a, b) => b.creators - a.creators || b.streams - a.streams).slice(0, perGame));
  }
  return suggestions;
}

/** n-grams (1–3 words) of the missed titles → the creators using them. */
function minePhrases(rows: readonly { creatorId: string; normalized: string[] }[]): Map<string, Set<string>> {
  const phrases = new Map<string, Set<string>>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const title of row.normalized) {
      const words = title.split(' ').filter(Boolean);
      for (let n = 1; n <= MAX_NGRAM; n++) {
        for (let i = 0; i + n <= words.length; i++) seen.add(words.slice(i, i + n).join(' '));
      }
    }
    for (const phrase of seen) (phrases.get(phrase) ?? phrases.set(phrase, new Set()).get(phrase)!).add(row.creatorId);
  }
  return phrases;
}

/** At least one uncommon word of 3+ letters, and not a generic single word. */
function isDistinctive(phrase: string): boolean {
  const words = phrase.split(' ');
  return !isGenericKeyword(phrase) && words.some((w) => w.length >= 3 && !/^\d+$/.test(w) && !isCommonWord(w));
}

/** "Order of the Sinking Star" → "ootss"; "A Weird Game About Sausage" → "weird game about sausage". */
function nameVariants(name: string): [string, AliasSuggestion['source']][] {
  const words = normalize(name).split(' ').filter(Boolean);
  const variants: [string, AliasSuggestion['source']][] = [];
  if (words.length >= 3 && words.every((w) => /^\p{L}/u.test(w))) variants.push([words.map((w) => w[0]).join(''), 'acronym']);
  if (words.length >= 3 && ['a', 'an', 'the'].includes(words[0]!)) variants.push([words.slice(1).join(' '), 'no-article']);
  return variants;
}

/** Drops a phrase when a shorter one inside it already catches as many creators ("jumanji night" vs "jumanji"). */
function dropSubsumed(list: AliasSuggestion[]): AliasSuggestion[] {
  return list.filter(
    (s) => !list.some((o) => o !== s && ` ${s.value} `.includes(` ${o.value} `) && o.creators >= s.creators),
  );
}

export function aliasRow(s: AliasSuggestion): string[] {
  return [s.game, String(s.steamAppId ?? ''), s.kind, s.value, String(s.creators), String(s.streams), String(s.falsePositives), s.source, s.example];
}

export interface AliasImportRow {
  line: number;
  steamAppId: number;
  kind: 'alias' | 'reject';
  value: string;
}

/** Validates a reviewed aliases CSV: `steamAppId`, `kind` (alias | reject) and `value` per row. */
export function parseAliasRows(records: Record<string, string>[]): { rows: AliasImportRow[]; errors: string[] } {
  const rows: AliasImportRow[] = [];
  const errors: string[] = [];
  for (const [i, record] of records.entries()) {
    const line = i + 2;
    const steamAppId = Number(record.steamAppId);
    const kind = record.kind?.trim() || 'alias';
    const value = record.value?.trim() ?? '';
    if (!Number.isInteger(steamAppId) || steamAppId <= 0) errors.push(`line ${line}: needs a numeric steamAppId`);
    else if (kind !== 'alias' && kind !== 'reject') errors.push(`line ${line}: kind must be alias or reject`);
    else if (normalize(value) === '') errors.push(`line ${line}: value has no letters or digits`);
    else rows.push({ line, steamAppId, kind, value });
  }
  return { rows, errors };
}
