// YouTube quotas reset at midnight Pacific Time (developers.google.com/youtube/v3/determine_quota_cost).
const PACIFIC = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The quota day an instant belongs to, as YYYY-MM-DD in Pacific Time (DST-aware). */
export function quotaDay(at: Date): string {
  return PACIFIC.format(at);
}

export const quotaKey = (at: Date) => `youtube:${quotaDay(at)}`;

export interface QuotaUse {
  searches: number;
  units: number;
}

export interface QuotaBudget {
  /** search.list calls per day we allow ourselves (Google's limit is 100). */
  searches: number;
  /** Other units per day (Google's limit is 10,000). */
  units: number;
}

/**
 * Hours between searches of one game: the plan's interval, stretched when there are more games
 * than daily searches so each still gets its turn (e.g. 180 games on 90 searches → every 48 h).
 */
export function searchIntervalHours(planHours: number, games: number, searchesPerDay: number): number {
  if (searchesPerDay <= 0) return Infinity;
  return Math.max(planHours, (24 * games) / searchesPerDay);
}
