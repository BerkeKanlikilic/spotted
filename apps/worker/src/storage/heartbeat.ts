import type { Db } from '@spotted/db';
import type { HeartbeatStore } from '../notify/heartbeat.js';
import { quotaKey, type QuotaBudget } from '../youtube/quota.js';
import { getQuota } from './youtube.js';

const LAST_SENT = 'heartbeat.lastSentAt';

export interface HeartbeatStoreOptions {
  /** The YouTube budget, when YouTube is enabled (today's use is shown against it). */
  youtube?: QuotaBudget | null;
  now?: () => Date;
}

export function createHeartbeatStore(db: Db, options: HeartbeatStoreOptions = {}): HeartbeatStore {
  const now = options.now ?? (() => new Date());
  return {
    lastSentAt: async () => {
      const row = await db.workerState.findUnique({ where: { key: LAST_SENT } });
      return row ? new Date(row.value) : null;
    },
    markSent: async (at) => {
      const value = at.toISOString();
      await db.workerState.upsert({ where: { key: LAST_SENT }, create: { key: LAST_SENT, value }, update: { value } });
    },
    // Counts only (no rows loaded): the worker's memory stays flat as data grows.
    stats: async (since) => {
      const [modes, platforms, newCreators, alertsSent, category, caught, items, pending, clipsFound, users, activeWorkspaces, quota] = await Promise.all([
        db.workspaceGame.groupBy({ by: ['mode'], where: { isActive: true }, _count: { _all: true } }),
        db.sighting.groupBy({ by: ['platform'], where: { firstSeenAt: { gte: since } }, _count: { _all: true } }),
        db.creator.count({ where: { firstSeenAt: { gte: since } } }),
        db.coverageItem.count({ where: { sharedAt: { gte: since }, isTest: false } }),
        db.sighting.count({ where: { matchSource: 'category' } }),
        db.sighting.count({ where: { matchSource: 'category', titleMatches: true } }),
        db.coverageItem.groupBy({
          by: ['platform'],
          where: { discoveredAt: { gte: since }, isTest: false, workspaceGame: { mode: 'alert' } },
          _count: { _all: true },
        }),
        db.coverageItem.count({ where: { status: 'pending', isTest: false, workspaceGame: { mode: 'alert', isActive: true } } }),
        db.coverageItem.count({ where: { type: 'clip', discoveredAt: { gte: since }, isTest: false, workspaceGame: { mode: 'alert' } } }),
        db.user.count(),
        db.workspace.count({ where: { kind: { not: 'research' }, games: { some: { isActive: true } } } }),
        options.youtube ? getQuota(db, quotaKey(now())) : Promise.resolve(null),
      ]);
      const mode = (m: 'alert' | 'observe') => modes.find((row) => row.mode === m)?._count._all ?? 0;
      return {
        alertGames: mode('alert'),
        observeGames: mode('observe'),
        sightingsByPlatform: Object.fromEntries(platforms.map((row) => [row.platform, row._count._all])),
        newCreators,
        alertsSent,
        recall: { caught, total: category },
        newItemsByPlatform: Object.fromEntries(items.map((row) => [row.platform, row._count._all])),
        pendingModeration: pending,
        clipsFound,
        users,
        activeWorkspaces,
        youtube: quota && options.youtube ? { ...quota, budget: options.youtube } : null,
      };
    },
  };
}
