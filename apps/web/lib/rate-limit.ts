import 'server-only';
import { getTranslations } from 'next-intl/server';
import { createRateLimiter } from '@spotted/core/lib/rate-limit';

const MINUTE = 60_000;
const g = globalThis as unknown as { cwLimits?: Record<'write' | 'heavy', (key: string) => boolean> };

/**
 * Per user, per minute. `write`: everyday actions, enough to clear a moderation queue by hand.
 * `heavy`: actions that call Steam, Twitch or Discord, or read a whole export.
 */
const limits = () =>
  (g.cwLimits ??= {
    write: createRateLimiter({ limit: 120, windowMs: MINUTE }),
    heavy: createRateLimiter({ limit: 12, windowMs: MINUTE }),
  });

/** The refusal for a user over the limit, in their language. */
export const tooFast = async () => (await getTranslations('Errors'))('tooFast');

/** Counts one call for the user; false when they are over the limit. */
export const withinLimit = (userId: string, kind: 'write' | 'heavy') => limits()[kind](`${kind}:${userId}`);
