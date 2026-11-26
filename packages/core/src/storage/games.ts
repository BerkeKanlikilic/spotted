// Games are global (one row per Steam app, polled once); tracking is per workspace (WorkspaceGame:
// mode, keywords, aliases, reject words, channels, policy). Every write path — worker, CLI,
// dashboard — goes through these functions, so plan limits are checked in one place.
import type { Db, Game, WorkspaceGame } from '@spotted/db';
import { normalize } from '../matcher.js';
import { foundCategories, type Readiness } from '../readiness/readiness.js';
import type { GameMode, Platform, TrackedGame, Tracker } from '../types.js';

/** The internal workspace holding the research watchlist (observe games; seeded by the migration). */
export const RESEARCH_WORKSPACE_ID = 'research';

/** A tracker with its game: what the CLI and the dashboard work with. */
export type TrackerWithGame = WorkspaceGame & { game: Game };

// Platform → Game column holding that platform's cached category id.
const CATEGORY_COLUMN = {
  twitch: 'twitchCategoryId',
  kick: 'kickCategoryId',
} as const satisfies Record<Platform, keyof Game>;

export function toTracker(row: WorkspaceGame): Tracker {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    mode: row.mode,
    keywords: row.keywords,
    aliases: row.aliases,
    rejectWords: row.rejectWords,
    policy: { autoApproveCategoryMatches: row.autoApproveCategoryMatches, minViewers: row.minViewers },
  };
}

export function toTrackedGame(game: Game & { trackers: WorkspaceGame[] }): TrackedGame {
  const categories: TrackedGame['categories'] = {};
  for (const [platform, column] of Object.entries(CATEGORY_COLUMN) as [Platform, keyof Game][]) {
    const id = game[column];
    if (typeof id === 'string') categories[platform] = id;
  }
  return {
    id: game.id,
    name: game.name,
    trackers: game.trackers.map(toTracker),
    categories,
    categoryCheckedAt: game.categoryCheckedAt,
  };
}

/** Games at least one workspace actively tracks, each with its active trackers. */
export async function listActiveGames(db: Db): Promise<TrackedGame[]> {
  const games = await db.game.findMany({
    where: { trackers: { some: { isActive: true } } },
    include: { trackers: { where: { isActive: true }, orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  });
  return games.map(toTrackedGame);
}

/**
 * Stores categories that were found (a null lookup never erases a known id) and the check time.
 * Returns the platforms whose category *appeared*: unknown before although the game had already
 * been checked — not the first lookup of a newly added game.
 */
export async function saveCategories(
  db: Db,
  gameId: string,
  found: Partial<Record<Platform, string | null>>,
  checkedAt: Date | null,
): Promise<Platform[]> {
  const game = await db.game.findUniqueOrThrow({
    where: { id: gameId },
    select: { twitchCategoryId: true, kickCategoryId: true, categoryCheckedAt: true, readinessCheckedAt: true },
  });
  const checkedBefore = game.categoryCheckedAt !== null || game.readinessCheckedAt !== null;
  const data: Partial<Record<(typeof CATEGORY_COLUMN)[Platform], string>> & { categoryCheckedAt?: Date } = {};
  const appeared: Platform[] = [];
  for (const [platform, id] of Object.entries(found) as [Platform, string | null][]) {
    const column = CATEGORY_COLUMN[platform];
    if (!id || game[column] === id) continue;
    data[column] = id;
    if (game[column] === null && checkedBefore) appeared.push(platform);
  }
  if (checkedAt) data.categoryCheckedAt = checkedAt;
  if (Object.keys(data).length > 0) await db.game.update({ where: { id: gameId }, data });
  return appeared;
}

/** Stores a readiness check (IGDB id, categories found, check time); returns categories that appeared. */
export async function saveReadiness(db: Db, gameId: string, readiness: Readiness, at: Date): Promise<Platform[]> {
  const appeared = await saveCategories(db, gameId, foundCategories(readiness), null);
  await db.game.update({
    where: { id: gameId },
    data: { readinessCheckedAt: at, ...(readiness.igdb.status === 'found' && { igdbId: readiness.igdb.id }) },
  });
  return appeared;
}

export interface NewGame {
  steamAppId: number | null;
  name: string;
  keywords: string[];
  mode: GameMode;
  twitchCategoryId?: string | null;
}

export class GameExistsError extends Error {
  override name = 'GameExistsError';
}

export class PlanLimitError extends Error {
  override name = 'PlanLimitError';
}

export type WordRuleCode = 'keywordLimit' | 'aliasLimit' | 'keywordLength' | 'aliasLength' | 'noKeyword' | 'notInName' | 'tooCommon' | 'otherGame';

/** A keyword or alias list broke a plan limit or a matching rule. The message is English (CLI, logs); the dashboard translates `code` + `params`. */
export class WordRuleError extends Error {
  override name = 'WordRuleError';
  constructor(
    message: string,
    readonly code: WordRuleCode,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

const MAX_PHRASE_LENGTH = 100;

export type WordLimits = { keywords: number; aliases: number };

/** The plan's list sizes; null for the internal research workspace (no limits). */
export async function wordLimits(db: Db, workspaceId: string): Promise<WordLimits | null> {
  const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, include: { plan: true } });
  return workspace.kind === 'research' ? null : { keywords: workspace.plan.maxKeywords, aliases: workspace.plan.maxAliases };
}

/** A list may not grow past the plan's size; one already over (the plan changed) may only shrink. */
export async function assertWordLimits(
  db: Db,
  workspaceId: string,
  next: Partial<Record<'keywords' | 'aliases', readonly string[]>>,
  current: Partial<Record<'keywords' | 'aliases', readonly string[]>> = {},
): Promise<void> {
  const limits = await wordLimits(db, workspaceId);
  if (!limits) return;
  for (const [list, kind] of [['keywords', 'keyword'], ['aliases', 'alias']] as const) {
    const values = next[list] ?? [];
    if (values.length > limits[list] && values.length > (current[list]?.length ?? 0)) {
      throw new WordRuleError(`Your plan allows ${limits[list]} ${list} per game.`, `${kind}Limit`, { limit: limits[list] });
    }
    if (values.some((v) => v.length > MAX_PHRASE_LENGTH)) throw new WordRuleError(`Keep ${list} under ${MAX_PHRASE_LENGTH} characters.`, `${kind}Length`, { max: MAX_PHRASE_LENGTH });
  }
}

/** Alert games count against the workspace plan's maxGames; observe (research) games don't. */
export async function assertAlertSlot(db: Db, workspaceId: string, exceptTrackerId?: string): Promise<void> {
  const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, include: { plan: true } });
  const alertGames = await db.workspaceGame.count({
    where: { workspaceId, mode: 'alert', ...(exceptTrackerId && { id: { not: exceptTrackerId } }) },
  });
  if (alertGames >= workspace.plan.maxGames) {
    throw new PlanLimitError(
      'The ' + workspace.plan.name + ' plan allows ' + workspace.plan.maxGames + ' alert game(s) and this workspace has ' +
        alertGames + '. Use --mode observe, or switch another game to observe first.',
    );
  }
}

/**
 * Starts tracking a game in a workspace: the global Game is found by Steam app id (or created),
 * then the workspace's tracker is added with its own keywords and mode. A game the workspace
 * already tracks is an error; an alert tracker needs a free slot on the workspace's plan.
 */
export async function addGame(db: Db, game: NewGame, workspaceId: string): Promise<TrackerWithGame> {
  const existing = game.steamAppId === null ? null : await db.game.findUnique({ where: { steamAppId: game.steamAppId } });
  if (existing) {
    const tracked = await db.workspaceGame.findUnique({ where: { workspaceId_gameId: { workspaceId, gameId: existing.id } } });
    if (tracked) throw new GameExistsError(`Steam app ${game.steamAppId} is already tracked as "${existing.name}" (${tracked.id})`);
  }
  if (game.mode === 'alert') await assertAlertSlot(db, workspaceId);
  await assertWordLimits(db, workspaceId, { keywords: game.keywords });
  const global =
    existing ??
    (await db.game.create({
      data: { steamAppId: game.steamAppId, name: game.name, twitchCategoryId: game.twitchCategoryId ?? null },
    }));
  return db.workspaceGame.create({
    data: { workspaceId, gameId: global.id, keywords: game.keywords, mode: game.mode },
    include: { game: true },
  });
}

export interface TrackerListing extends TrackerWithGame {
  sightings: number;
}

/** Every tracker (all workspaces, or one), alert games first. Sightings are per (global) game. */
export async function listTrackers(db: Db, workspaceId?: string): Promise<TrackerListing[]> {
  const rows = await db.workspaceGame.findMany({
    where: workspaceId ? { workspaceId } : {},
    orderBy: [{ mode: 'asc' }, { createdAt: 'asc' }],
    include: { game: { include: { _count: { select: { sightings: true } } } } },
  });
  return rows.map(({ game: { _count, ...game }, ...tracker }) => ({ ...tracker, game, sightings: _count.sightings }));
}

export class AmbiguousGameError extends Error {
  override name = 'AmbiguousGameError';
}

/**
 * Finds a tracker by its id, its game's id or — for an all-digits reference — its game's Steam app
 * id. A game tracked by several workspaces needs `workspaceId` to say which one.
 */
export async function findTracker(db: Db, ref: string, workspaceId?: string): Promise<TrackerWithGame | null> {
  const byId = await db.workspaceGame.findUnique({ where: { id: ref }, include: { game: true } });
  if (byId) return !workspaceId || byId.workspaceId === workspaceId ? byId : null;
  const gameWhere = /^\d+$/.test(ref) ? { OR: [{ steamAppId: Number(ref) }, { id: ref }] } : { id: ref };
  const trackers = await db.workspaceGame.findMany({
    where: { game: gameWhere, ...(workspaceId && { workspaceId }) },
    include: { game: true },
    orderBy: { createdAt: 'asc' },
  });
  if (trackers.length > 1) {
    throw new AmbiguousGameError(
      `"${ref}" is tracked by ${trackers.length} workspaces (${trackers.map((t) => t.workspaceId).join(', ')}); pass --workspace <id>`,
    );
  }
  return trackers[0] ?? null;
}

/** A global game by id or Steam app id (readiness and categories are per game, not per workspace). */
export async function findGame(db: Db, ref: string): Promise<Game | null> {
  if (/^\d+$/.test(ref)) {
    const bySteam = await db.game.findUnique({ where: { steamAppId: Number(ref) } });
    if (bySteam) return bySteam;
  }
  return (await db.game.findUnique({ where: { id: ref } })) ?? (await db.workspaceGame.findUnique({ where: { id: ref }, include: { game: true } }))?.game ?? null;
}

export async function setTrackerActive(db: Db, trackerId: string, isActive: boolean): Promise<TrackerWithGame> {
  return db.workspaceGame.update({ where: { id: trackerId }, data: { isActive }, include: { game: true } });
}

export interface GameSettings {
  mode?: GameMode;
  moderationChannelId?: string | null;
  streamChannelId?: string | null;
  videoChannelId?: string | null;
  clipChannelId?: string | null;
  fallbackChannelId?: string | null;
  minViewers?: number;
  autoApproveCategoryMatches?: boolean;
}

/** Channel config, moderation policy and mode of one tracker; switching to alert checks the plan limit. */
export async function updateGameSettings(db: Db, trackerId: string, settings: GameSettings): Promise<TrackerWithGame> {
  const tracker = await db.workspaceGame.findUniqueOrThrow({ where: { id: trackerId } });
  if (settings.mode === 'alert' && tracker.mode !== 'alert') await assertAlertSlot(db, tracker.workspaceId, tracker.id);
  if (settings.minViewers !== undefined && !(Number.isInteger(settings.minViewers) && settings.minViewers >= 0)) {
    throw new Error('minViewers must be a whole number of 0 or more');
  }
  return db.workspaceGame.update({ where: { id: trackerId }, data: settings, include: { game: true } });
}

export type WordList = 'keywords' | 'aliases' | 'rejectWords';

/** Trimmed, non-empty entries, one per normalized form (first spelling wins). */
export function cleanWordList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values
    .map((v) => v.trim().replace(/\s+/g, ' '))
    .filter((v) => {
      const key = normalize(v);
      if (key === '' || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Replaces a tracker's word lists (the dashboard edits them whole). Keywords can't be empty. */
export async function setWordLists(
  db: Db,
  trackerId: string,
  lists: Partial<Record<WordList, readonly string[]>>,
): Promise<TrackerWithGame> {
  const data: Partial<Record<WordList, string[]>> = {};
  for (const [list, values] of Object.entries(lists) as [WordList, readonly string[]][]) data[list] = cleanWordList(values);
  if (data.keywords?.length === 0) throw new WordRuleError('A game needs at least one keyword.', 'noKeyword');
  const tracker = await db.workspaceGame.findUniqueOrThrow({ where: { id: trackerId }, select: { workspaceId: true, keywords: true, aliases: true } });
  await assertWordLimits(db, tracker.workspaceId, data, tracker);
  return db.workspaceGame.update({ where: { id: trackerId }, data, include: { game: true } });
}

/**
 * Adds or removes one keyword / alias / reject word of a tracker. Comparison is by normalized
 * form, so "Sausage Game" and "sausage-game" are the same entry. Returns the list after the change.
 * The last keyword can't be removed (a tracker must match on something).
 */
export async function editWordList(
  db: Db,
  trackerId: string,
  list: WordList,
  op: 'add' | 'rm',
  value: string,
): Promise<{ list: string[]; changed: boolean }> {
  const tracker = await db.workspaceGame.findUniqueOrThrow({ where: { id: trackerId }, select: { workspaceId: true, keywords: true, aliases: true, rejectWords: true } });
  const current = tracker[list];
  const key = normalize(value);
  if (key === '') throw new Error(`"${value}" has no letters or digits to match on`);
  const exists = current.some((v) => normalize(v) === key);
  if (exists === (op === 'add')) return { list: current, changed: false };
  const next = op === 'add' ? [...current, value.trim()] : current.filter((v) => normalize(v) !== key);
  if (list === 'keywords' && next.length === 0) throw new Error('A game needs at least one keyword');
  if (list !== 'rejectWords') await assertWordLimits(db, tracker.workspaceId, { [list]: next }, { [list]: current });
  await db.workspaceGame.update({ where: { id: trackerId }, data: { [list]: next } });
  return { list: next, changed: true };
}
