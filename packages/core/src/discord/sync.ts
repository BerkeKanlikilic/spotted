import type { Game } from '@spotted/db';
import { moderatedMessage, type OutgoingMessage } from './messages.js';

type Posted = Parameters<typeof moderatedMessage>[0] & { moderationChannelId: string | null; moderationMessageId: string | null; game: Pick<Game, 'name'> };

/**
 * After moderating from the dashboard: the queue messages of the changed items show the result and
 * lose their buttons. Items never posted are skipped. Returns how many edits failed; the moderation
 * itself stands either way (a click on a stale button shows the stored result).
 */
export async function syncModeratedMessages(
  bot: { edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<void> },
  items: readonly Posted[],
): Promise<number> {
  const results = await Promise.allSettled(
    items.flatMap((i) => (i.moderationChannelId && i.moderationMessageId ? [bot.edit(i.moderationChannelId, i.moderationMessageId, moderatedMessage(i, i.game.name))] : [])),
  );
  return results.filter((r) => r.status === 'rejected').length;
}
