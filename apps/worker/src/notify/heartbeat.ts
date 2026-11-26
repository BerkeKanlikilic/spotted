import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';

export interface HeartbeatStats {
  alertGames: number;
  observeGames: number;
  sightingsByPlatform: Record<string, number>; // last 24h, by first-seen time
  newCreators: number; // last 24h
  alertsSent: number; // last 24h: coverage items shared to Discord
  recall: { caught: number; total: number }; // all time, category sightings
  newItemsByPlatform: Record<string, number>; // last 24h: coverage items of alert games
  pendingModeration: number; // alert games' items waiting in the queue now
  clipsFound: number; // last 24h: clip items of alert games
  users: number; // signed up, all time
  activeWorkspaces: number; // customers' workspaces with an active game
  youtube: { searches: number; units: number; budget: { searches: number; units: number } } | null; // today (Pacific)
}

export interface HeartbeatStore {
  lastSentAt(): Promise<Date | null>;
  markSent(at: Date): Promise<void>;
  stats(since: Date): Promise<HeartbeatStats>;
}

const HOUR = 60 * 60 * 1000;
const fmt = (n: number) => n.toLocaleString('en-US');

export function buildHeartbeat(stats: HeartbeatStats, now: Date): string {
  const sightings = Object.values(stats.sightingsByPlatform).reduce((a, b) => a + b, 0);
  const byPlatform = Object.entries(stats.sightingsByPlatform)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([platform, n]) => `${platform} ${fmt(n)}`)
    .join(', ');
  const { caught, total } = stats.recall;
  const items = Object.entries(stats.newItemsByPlatform).sort(([a], [b]) => a.localeCompare(b));
  const itemTotal = items.reduce((n, [, c]) => n + c, 0);
  const yt = stats.youtube;
  return [
    `💓 Spotted is alive — ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `Tracking ${stats.alertGames + stats.observeGames} games (${stats.alertGames} alert, ${stats.observeGames} observe).`,
    `Users: ${fmt(stats.users)} signed up, ${fmt(stats.activeWorkspaces)} active workspaces.`,
    `Last 24 h: ${fmt(sightings)} sightings${byPlatform ? ` (${byPlatform})` : ''}, ${fmt(stats.newCreators)} new creators, ${fmt(stats.alertsSent)} alerts sent.`,
    total > 0
      ? `Title-match recall to date: ${Math.round((caught / total) * 100)}% (${fmt(caught)} of ${fmt(total)} category streams).`
      : 'Title-match recall to date: no category streams yet.',
    `Coverage (24 h): ${fmt(itemTotal)} new items${items.length ? ` (${items.map(([p, n]) => `${p} ${fmt(n)}`).join(', ')})` : ''}; ${fmt(stats.pendingModeration)} waiting for moderation.`,
    `Twitch clips (24 h): ${fmt(stats.clipsFound)} found.`,
    yt
      ? `YouTube today (Pacific): ${fmt(yt.searches)}/${fmt(yt.budget.searches)} searches, ${fmt(yt.units)}/${fmt(yt.budget.units)} units.`
      : 'YouTube: off (no API key).',
  ].join('\n');
}

export interface HeartbeatOptions {
  store: HeartbeatStore;
  send: (content: string) => Promise<void>;
  logger: Logger;
  /** 0 disables the heartbeat. */
  intervalMs: number;
  /** After a failed send, wait this long before trying again (not every cycle). */
  retryMs?: number;
  now?: () => Date;
}

/**
 * Posts a short status message every `intervalMs` (24h). The last send time lives in the DB,
 * so restarts and deploys don't reset the schedule; a dead worker shows up as a missing message.
 */
export class Heartbeat {
  private nextDueAt: number | undefined;

  constructor(private readonly options: HeartbeatOptions) {}

  /** Call once per cycle; sends when due. Never throws. */
  async tick(): Promise<void> {
    const { store, intervalMs, logger } = this.options;
    if (intervalMs <= 0) return;
    const now = (this.options.now ?? (() => new Date()))();
    try {
      if (this.nextDueAt === undefined) {
        const last = await store.lastSentAt();
        this.nextDueAt = last ? last.getTime() + intervalMs : now.getTime();
      }
      if (now.getTime() < this.nextDueAt) return;

      const content = buildHeartbeat(await store.stats(new Date(now.getTime() - 24 * HOUR)), now);
      await this.options.send(content);
      await store.markSent(now);
      this.nextDueAt = now.getTime() + intervalMs;
      logger.info('heartbeat sent');
    } catch (err) {
      this.nextDueAt = now.getTime() + (this.options.retryMs ?? HOUR);
      logger.error({ err: errorMessage(err) }, 'heartbeat failed; retrying in an hour');
    }
  }
}
