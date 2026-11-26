import { isCommonWord } from './common-words.js';

// Mapped explicitly *before* lowercasing: JS lowercases 'İ' to 'i' + combining dot (U+0307),
// and 'ı' has no decomposition, so neither survives NFKD + mark-stripping as a plain 'i'.
const TURKISH: Record<string, string> = {
  ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ç: 'c', Ç: 'c', ö: 'o', Ö: 'o', ü: 'u', Ü: 'u',
};

// Standalone Roman numerals I–X are written as digits, so "Schedule I" and "Schedule 1" are the
// same text. Titles and keywords both go through this, so the pronoun "I" becoming "1" is harmless.
const ROMAN: Record<string, string> = {
  i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10',
};

// Scripts written without spaces. Where one meets Latin/Cyrillic/digits, a word boundary is
// assumed: "ラブ鯖SCUM！" has the word "scum", "玩NextStationIs" has "nextstationis".
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}ーｰ]/u;

function splitScripts(run: string): string {
  let out = '';
  let previous: boolean | undefined;
  for (const ch of run) {
    const unspaced = UNSPACED.test(ch);
    if (previous !== undefined && unspaced !== previous) out += ' ';
    out += ch;
    previous = unspaced;
  }
  return out;
}

/** Lowercase letters and digits of any script, single-spaced; Roman numerals left as written. */
function normalizeText(s: string): string {
  return s
    .replace(/[™®©℠]/g, ' ') // NFKD would turn ™ into "TM" (Steam names carry them; Twitch's don't)
    .replace(/[ıİşŞğĞçÇöÖüÜ]/g, (ch) => TURKISH[ch] ?? ch)
    .normalize('NFKD') // also splits Ⅳ into IV and full-width letters into ASCII
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\p{L}\p{N}]+/gu, splitScripts)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const numerals = (normalized: string) => normalized.split(' ').map((token) => ROMAN[token] ?? token).join(' ');

/**
 * The one text normalizer: lowercase, diacritics stripped (Turkish letters mapped first),
 * punctuation removed, whitespace collapsed, standalone Roman numerals I–X → 1–10.
 */
export function normalize(s: string): string {
  return numerals(normalizeText(s));
}

const stripSpaces = (s: string) => s.replaceAll(' ', '');

/** Space-stripped keywords shorter than this are too generic to match inside joined words. */
const MIN_COMPACT_LENGTH = 6;
/** Single-word keywords this short are too generic to trust ("tp", "sod"). */
const MIN_TRUSTED_LENGTH = 4;

/**
 * A keyword that is one common English word (or very short, or a number) matches plenty of
 * unrelated titles — "Peak", "Misery". Matches on it always need moderation, never auto-approval.
 * Short CJK words ("夢之形") are not short in meaning, so the length rule skips them.
 */
export function isGenericKeyword(keyword: string): boolean {
  const k = normalize(keyword);
  if (k === '' || k.includes(' ')) return false;
  return (k.length < MIN_TRUSTED_LENGTH && !UNSPACED.test(k)) || /^\d+$/.test(k) || isCommonWord(k);
}

export interface MatchRules {
  /** The game's own name and its variants. */
  keywords: readonly string[];
  /** What people call it instead ("sausage game"). */
  aliases?: readonly string[];
  /** A title containing any of these never matches ("dark souls" for a game named "Misery"). */
  rejectWords?: readonly string[];
}

export interface TitleMatch {
  /** `title` if a name keyword matched, else `alias`. */
  source: 'title' | 'alias';
  /** The first keyword (as configured) that matched. */
  keyword: string;
  /** Every matching keyword is generic: never auto-approve this match. */
  needsModeration: boolean;
}

interface PreparedKeyword {
  keyword: string;
  source: TitleMatch['source'];
  generic: boolean;
  spaced: string;
  compact: string[];
}

function prepare(keyword: string, source: TitleMatch['source']): PreparedKeyword | null {
  const k = normalize(keyword);
  if (k === '') return null;
  // Joined forms are matched both with digits and as written: "#ScheduleI" and "#Schedule1".
  const compact = k.includes(' ')
    ? [...new Set([stripSpaces(k), stripSpaces(normalizeText(keyword))])].filter((c) => c.length >= MIN_COMPACT_LENGTH)
    : [];
  return { keyword, source, generic: isGenericKeyword(keyword), spaced: ` ${k} `, compact };
}

/** The title with spaces removed, plus where its words started and ended in that string. */
function joined(normalizedText: string): { text: string; boundaries: Set<number> } {
  const boundaries = new Set([0]);
  let at = 0;
  for (const word of normalizedText.split(' ')) boundaries.add((at += word.length));
  return { text: stripSpaces(normalizedText), boundaries };
}

/** `compact` occurs in the joined title starting and ending on word boundaries. */
function joinedMatch(title: { text: string; boundaries: Set<number> }, compact: string): boolean {
  for (let i = title.text.indexOf(compact); i !== -1; i = title.text.indexOf(compact, i + 1)) {
    if (title.boundaries.has(i) && title.boundaries.has(i + compact.length)) return true;
  }
  return false;
}

/**
 * Prepares a game's rules once; the result takes an already-`normalize`d title (or description)
 * and says whether and how it matches.
 *
 * A keyword matches as whole words ("peak" matches "PEAK with friends", not "speaking"), or — for
 * multi-word keywords of 6+ letters — as whole words written together (`NextStationIs`,
 * `#nextstationis`, `nextstation is`), never inside a longer word ("next stationary").
 * Reject words veto a match and only match as whole words.
 */
export function gameMatcher(rules: MatchRules): (normalizedText: string) => TitleMatch | null {
  const keywords = [
    ...rules.keywords.map((k) => prepare(k, 'title')),
    ...(rules.aliases ?? []).map((k) => prepare(k, 'alias')),
  ].filter((k): k is PreparedKeyword => k !== null);
  const rejects = (rules.rejectWords ?? []).map((w) => normalize(w)).filter(Boolean).map((w) => ` ${w} `);

  return (normalizedText) => {
    const t = ` ${normalizedText} `;
    let title: ReturnType<typeof joined> | undefined;
    const matched = keywords.filter(
      (k) => t.includes(k.spaced) || k.compact.some((c) => joinedMatch((title ??= joined(normalizedText)), c)),
    );
    if (matched.length === 0 || rejects.some((r) => t.includes(r))) return null;
    const best = matched.find((k) => k.source === 'title') ?? matched[0]!;
    return { source: best.source, keyword: best.keyword, needsModeration: matched.every((k) => k.generic) };
  };
}

/**
 * Matches when any of several rule sets matches — every workspace tracking a game has its own
 * keywords, aliases and reject words; a sighting counts if one of them catches the title. A name
 * keyword match wins over an alias match.
 */
export function anyMatcher(ruleSets: readonly MatchRules[]): (normalizedText: string) => TitleMatch | null {
  const matchers = ruleSets.map((rules) => gameMatcher(rules));
  return (normalizedText) => {
    let alias: TitleMatch | null = null;
    for (const matches of matchers) {
      const found = matches(normalizedText);
      if (found?.source === 'title') return found;
      alias ??= found;
    }
    return alias;
  };
}

/** True if the title matches any keyword (see `gameMatcher`). */
export function matchesGame(title: string, keywords: readonly string[]): boolean {
  return gameMatcher({ keywords })(normalize(title)) !== null;
}

/** A store name as platforms list it: no ™/®/©, single spaces. Twitch's exact-name lookup needs this. */
export function cleanGameName(name: string): string {
  return name.replace(/[™®©℠]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Default title keywords for a game name: the name itself (™/® dropped, a trailing "Demo" /
 * "Playtest" removed), its main title when a subtitle follows ':' or ' - ', and the joined form
 * of dotted acronyms ("R.E.P.O." → "repo").
 */
export function deriveKeywords(name: string): string[] {
  const clean = cleanGameName(name).replace(/[\s:–—-]*\b(demo|playtest)\s*$/i, '');
  const keywords = [clean];

  const main = clean.split(/\s*:\s+|\s+[-–—]\s+/)[0]?.trim() ?? '';
  if (main !== clean && (normalize(main).split(' ').length >= 2 || normalize(main).length >= 8)) keywords.push(main);

  // Letters as written: "V.I.P." is an acronym, not "5 1 p".
  const tokens = normalizeText(clean).split(' ');
  if (tokens.length >= 2 && tokens.every((token) => token.length === 1)) keywords.push(tokens.join(''));

  const seen = new Set<string>();
  return keywords.filter((k) => normalize(k) !== '' && !seen.has(normalize(k)) && seen.add(normalize(k)));
}
