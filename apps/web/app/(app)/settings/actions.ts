'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { Readiness } from '@spotted/core/readiness/readiness';
import type { ActionResult } from '@/app/(app)/onboarding/actions';
import { errorText, userError } from '@/lib/errors';
import { isLocale } from '@/lib/locale';
import { tooFast, withinLimit } from '@/lib/rate-limit';
import { runReadiness, twitchCatalog } from '@/lib/readiness';
import { requireWorkspace } from '@/lib/session';

const words = z.array(z.string().max(100)).max(50);
const matching = z.object({ keywords: words.min(1), aliases: words, rejectWords: words });
const policy = z.object({ minViewers: z.number().int().min(0).max(1_000_000), autoApproveCategoryMatches: z.boolean() });

/** The action's tracker: always the open workspace's alert game, never an id from the client. */
async function alertGame() {
  const { scope, user } = await requireWorkspace();
  const tracker = await scope.alertTracker();
  return { scope, tracker, user };
}

const refuse = async (key: string) => ({ ok: false, error: await errorText(key) }) as const;
const noGame = () => refuse('addGameFirst');
const slowDown = async () => ({ ok: false, error: await tooFast() }) as const;

/** Keywords, aliases and reject words; the next poll cycle uses them. */
export async function saveMatching(input: z.input<typeof matching>): Promise<ActionResult> {
  const parsed = matching.safeParse(input);
  if (!parsed.success) return refuse(input.keywords.length === 0 ? 'word.noKeyword' : 'checkLists');
  const { scope, tracker, user } = await alertGame();
  if (!withinLimit(user.id, 'heavy')) return slowDown();
  if (!tracker) return noGame();
  try {
    await scope.setWordLists(tracker.id, parsed.data, twitchCatalog());
  } catch (err) {
    return { ok: false, error: await userError(err) };
  }
  revalidatePath('/settings');
  return { ok: true, data: null };
}

/** What gets shared on its own: the minimum viewers and whether category matches are trusted. */
export async function savePolicy(input: z.input<typeof policy>): Promise<ActionResult> {
  const parsed = policy.safeParse(input);
  if (!parsed.success) return refuse('minViewers');
  const { scope, tracker, user } = await alertGame();
  if (!withinLimit(user.id, 'write')) return slowDown();
  if (!tracker) return noGame();
  try {
    await scope.updateTracker(tracker.id, parsed.data);
  } catch (err) {
    return { ok: false, error: await userError(err) };
  }
  revalidatePath('/settings');
  return { ok: true, data: null };
}

/** Takes a channel off the block list; its past items keep their label. */
export async function unblockChannel(ruleId: string): Promise<ActionResult> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'write')) return slowDown();
  const removed = await scope.removeBlockRule(ruleId);
  if (!removed) return refuse('notBlocked');
  revalidatePath('/settings');
  return { ok: true, data: null };
}

/** The language the bot posts in for this workspace; the dashboard's own language stays the visitor's. */
export async function saveLanguage(language: string): Promise<ActionResult> {
  if (!isLocale(language)) return refuse('badLanguage');
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'write')) return slowDown();
  await scope.setLanguage(language);
  revalidatePath('/settings');
  return { ok: true, data: null };
}

/** The readiness panel's "Re-check now". */
export async function recheckReadiness(): Promise<ActionResult<Readiness>> {
  const { tracker, user } = await alertGame();
  if (!withinLimit(user.id, 'heavy')) return slowDown();
  if (!tracker) return noGame();
  try {
    const readiness = await runReadiness(tracker.game);
    revalidatePath('/settings');
    return { ok: true, data: readiness };
  } catch (err) {
    return { ok: false, error: await userError(err) };
  }
}
