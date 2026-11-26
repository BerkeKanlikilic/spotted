import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import type { GameMode, Platform } from '@spotted/core/types';
import type { CategoryNotice } from '../core/poller.js';
import { checkReadiness, type Readiness, type ReadinessApis, type ReadinessGame } from '@spotted/core/readiness/readiness';

export interface ReadinessStore {
  /** Active games missing a category or IGDB entry, last checked before `before` (or never), alert games first. */
  listDue(before: Date, limit: number): Promise<(ReadinessGame & { id: string; mode: GameMode })[]>;
  /** Saves the check; returns the platforms whose category appeared. */
  save(gameId: string, readiness: Readiness, at: Date): Promise<Platform[]>;
}

export interface ReadinessMonitorOptions {
  store: ReadinessStore;
  apis: ReadinessApis;
  /** Platforms the worker scans (a category elsewhere doesn't change tracking). */
  platforms: readonly Platform[];
  onCategoryAppeared: (notice: CategoryNotice) => Promise<void>;
  logger: Logger;
  /** How often each incomplete game is re-checked (24 h). */
  intervalMs?: number;
  /** Games checked per tick (one tick per poll cycle), so a backlog is spread out. */
  perTick?: number;
  now?: () => Date;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Daily category readiness re-check for games without a category (or IGDB entry). When a category
 * appears it is stored — the poller scans it from the next cycle on — and announced once.
 */
export class ReadinessMonitor {
  constructor(private readonly options: ReadinessMonitorOptions) {}

  /** Call once per cycle. Never throws. */
  async tick(): Promise<void> {
    const { store, apis, logger, platforms } = this.options;
    const now = (this.options.now ?? (() => new Date()))();
    try {
      const due = await store.listDue(new Date(now.getTime() - (this.options.intervalMs ?? DAY)), this.options.perTick ?? 5);
      for (const game of due) {
        const readiness = await checkReadiness(game, apis);
        const appeared = await store.save(game.id, readiness, now);
        logger.info(
          { game: game.name, igdb: readiness.igdb.status, twitch: readiness.twitch.status, kick: readiness.kick.status },
          'category readiness checked',
        );
        for (const platform of appeared.filter((p) => platforms.includes(p))) {
          const check = readiness[platform];
          if (check.status !== 'found') continue;
          const stillMissing = platforms.filter((p) => readiness[p].status !== 'found');
          logger.info({ game: game.name, provider: platform, id: check.id }, 'category appeared; tracking the whole category from now on');
          try {
            await this.options.onCategoryAppeared({
              game: { id: game.id, name: game.name, mode: game.mode },
              platform,
              categoryId: check.id,
              categoryName: check.name,
              stillMissing,
            });
          } catch (err) {
            logger.error({ game: game.name, err: errorMessage(err) }, 'category notice failed');
          }
        }
      }
    } catch (err) {
      logger.error({ err: errorMessage(err) }, 'readiness check failed; retrying next cycle');
    }
  }
}
