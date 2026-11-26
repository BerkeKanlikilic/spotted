import { z } from 'zod';
import type { CoverageFilter } from '@spotted/core/storage/dashboard';

export type SearchParams = Record<string, string | string[] | undefined>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const schema = z.object({
  game: z.string().min(1).max(40).optional().catch(undefined),
  platform: z.enum(['twitch', 'kick', 'youtube']).optional().catch(undefined),
  type: z.enum(['stream', 'video', 'clip']).optional().catch(undefined),
  status: z.enum(['pending', 'approved_shared', 'approved_silent', 'auto_approved', 'rejected', 'blocked']).optional().catch(undefined),
  from: day.optional().catch(undefined),
  to: day.optional().catch(undefined),
});

/** The feed's URL query as a filter; anything invalid is ignored. Dates are whole UTC days. */
export function parseCoverageFilter(params: SearchParams): CoverageFilter {
  const single = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, (Array.isArray(v) ? v[0] : v) || undefined]));
  const { game, platform, type, status, from, to } = schema.parse(single);
  const date = (value: string | undefined, time: string) => {
    const d = value ? new Date(`${value}T${time}Z`) : null;
    return d && !Number.isNaN(d.getTime()) ? d : undefined;
  };
  const fromDate = date(from, '00:00:00.000');
  const toDate = date(to, '23:59:59.999');
  return {
    ...(game && { trackerId: game }),
    ...(platform && { platform }),
    ...(type && { type }),
    ...(status && { status }),
    ...(fromDate && { from: fromDate }),
    ...(toDate && { to: toDate }),
  };
}

/** The query string of the current filter, for the export link and paging. */
export function filterQuery(params: SearchParams, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  for (const key of ['game', 'platform', 'type', 'status', 'from', 'to']) {
    const value = params[key];
    if (typeof value === 'string' && value !== '') query.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return query.toString();
}
