'use server';
import { revalidatePath } from 'next/cache';
import { ACTION_STATUS, type ModerationAction } from '@spotted/core/coverage';
import { syncModeratedMessages } from '@spotted/core/discord/sync';
import type { ActionResult } from '@/app/(app)/onboarding/actions';
import { discordBot } from '@/lib/discord';
import { errorText, userError } from '@/lib/errors';
import { tooFast, withinLimit } from '@/lib/rate-limit';
import { requireWorkspace } from '@/lib/session';

/** The dashboard's four moderation buttons: the same `moderate()` as Discord's, then its queue message follows. */
export async function moderateItem(itemId: string, action: ModerationAction): Promise<ActionResult<{ changed: boolean; discordSynced: boolean }>> {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'write')) return { ok: false, error: await tooFast() };
  if (!Object.hasOwn(ACTION_STATUS, action)) return { ok: false, error: await errorText('unknownAction') };
  if (!user.discordId) return { ok: false, error: await errorText('noDiscordLink') };
  try {
    const result = await scope.moderate(itemId, action, { kind: 'discord', id: user.discordId, name: user.username ?? user.name });
    if (!result) return { ok: false, error: await errorText('itemGone') };
    let failed = 0;
    const bot = discordBot();
    if (result.changed && bot) failed = await syncModeratedMessages(bot, [result.item, ...result.alsoBlocked]);
    revalidatePath('/', 'layout');
    return { ok: true, data: { changed: result.changed, discordSynced: failed === 0 } };
  } catch (err) {
    return { ok: false, error: await userError(err) };
  }
}
