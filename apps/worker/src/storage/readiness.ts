import type { Db } from '@spotted/db';
import { saveReadiness } from '@spotted/core/storage/games';
import { isAlertGame } from '@spotted/core/types';
import type { ReadinessStore } from '../readiness/monitor.js';

export { saveReadiness };

/**
 * Actively tracked games missing a category or an IGDB entry whose readiness was last checked at
 * or before `before` (or never): alert games first, then the longest unchecked.
 */
export async function listReadinessDue(db: Db, before: Date, limit: number) {
  const games = await db.game.findMany({
    where: {
      trackers: { some: { isActive: true } },
      OR: [{ twitchCategoryId: null }, { kickCategoryId: null }, { igdbId: null }],
      AND: [{ OR: [{ readinessCheckedAt: null }, { readinessCheckedAt: { lte: before } }] }],
    },
    include: { trackers: { where: { isActive: true }, select: { mode: true } } },
    orderBy: { readinessCheckedAt: { sort: 'asc', nulls: 'first' } },
  });
  return games
    .map(({ trackers, ...game }) => ({ ...game, mode: isAlertGame({ trackers }) ? ('alert' as const) : ('observe' as const) }))
    .sort((a, b) => Number(b.mode === 'alert') - Number(a.mode === 'alert'))
    .slice(0, limit);
}

export function createReadinessStore(db: Db): ReadinessStore {
  return {
    listDue: (before, limit) => listReadinessDue(db, before, limit),
    save: (gameId, readiness, at) => saveReadiness(db, gameId, readiness, at),
  };
}
