import { parseModerationCustomId } from '@spotted/core/coverage';
import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import { clickNotice, moderatedMessage, type OutgoingMessage } from '@spotted/core/discord/messages';
import type { CoverageChannel, CoveragePublisher, CoverageStore } from './publisher.js';

/** A button click, as the Discord gateway delivers it. */
export interface ClickContext {
  customId: string;
  channelId: string;
  user: { id: string; name: string };
}

export type ClickReply =
  | { type: 'update'; message: OutgoingMessage } // edit the clicked message in place
  | { type: 'ephemeral'; content: string }; // a private note to the clicker

export interface ClickResult {
  reply: ClickReply;
  /** Work after the reply (Discord wants the reply within 3 s): sharing, updating other messages. */
  after?: () => Promise<void>;
}

export interface ModerationDeps {
  store: CoverageStore;
  publisher: Pick<CoveragePublisher, 'share'>;
  channel: CoverageChannel;
  logger: Logger;
  now?: () => Date;
}

/**
 * Handles a moderation button: calls `moderate()` and turns the queue message into its result
 * ("👍 Approved & Shared by @user"). Clicks only count in the item's own moderation channel.
 */
export async function handleModerationClick(ctx: ClickContext, deps: ModerationDeps): Promise<ClickResult> {
  const parsed = parseModerationCustomId(ctx.customId);
  if (!parsed) return { reply: { type: 'ephemeral', content: clickNotice('notOurs') } };

  const item = await deps.store.get(parsed.itemId);
  if (!item) return { reply: { type: 'ephemeral', content: clickNotice('gone') } };
  if (item.workspaceGame.moderationChannelId !== ctx.channelId) {
    return { reply: { type: 'ephemeral', content: clickNotice('wrongChannel', item) } };
  }

  const now = (deps.now ?? (() => new Date()))();
  const actor = { kind: 'discord', id: ctx.user.id, name: ctx.user.name } as const;
  const result = await deps.store.moderate(item.id, parsed.action, actor, now);
  if (!result) return { reply: { type: 'ephemeral', content: clickNotice('gone', item) } };

  deps.logger.info(
    { item: item.id, game: item.game.name, action: parsed.action, by: ctx.user.name, changed: result.changed },
    'coverage moderated',
  );
  // Already moderated (double click, or another worker during a deploy): show the stored result.
  const reply: ClickReply = { type: 'update', message: moderatedMessage(result.item, result.item.game.name) };
  if (!result.changed) return { reply };

  return {
    reply,
    after: async () => {
      if (parsed.action === 'share') await deps.publisher.share(item.id);
      for (const other of result.alsoBlocked) {
        if (!other.moderationChannelId || !other.moderationMessageId) continue;
        await deps.channel
          .edit(other.moderationChannelId, other.moderationMessageId, moderatedMessage(other, other.game.name))
          .catch((err: unknown) => deps.logger.warn({ item: other.id, err: errorMessage(err) }, 'could not update a blocked item’s message'));
      }
    },
  };
}
