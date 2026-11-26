import { wantsShare, type Actor, type ModerationAction } from '@spotted/core/coverage';
import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';
import type { ItemWithGame, ModerationResult } from '@spotted/core/storage/coverage';
import { moderatedMessage, moderationMessage, shareMessage, type OutgoingMessage } from '@spotted/core/discord/messages';

/** Where coverage messages go (the Discord bot's REST API) — faked in tests. */
export interface CoverageChannel {
  send(channelId: string, message: OutgoingMessage): Promise<{ messageId: string }>;
  edit(channelId: string, messageId: string, message: OutgoingMessage): Promise<void>;
}

/** Persistence the publisher needs; implemented by storage/coverage-store.ts. */
export interface CoverageStore {
  listToModerate(since: Date): Promise<ItemWithGame[]>;
  listToShare(since: Date): Promise<ItemWithGame[]>;
  get(id: string): Promise<ItemWithGame | null>;
  claim(id: string, now: Date, leaseMs: number): Promise<boolean>;
  release(id: string): Promise<void>;
  markModerationPosted(id: string, channelId: string, messageId: string): Promise<void>;
  markShared(id: string, channelId: string, messageId: string, at: Date): Promise<void>;
  moderate(id: string, action: ModerationAction, actor: Actor, now: Date): Promise<ModerationResult | null>;
}

export interface PublishSummary {
  queued: number; // posted to a moderation channel
  shared: number;
  failures: number;
}

export interface PublisherOptions {
  store: CoverageStore;
  channel: CoverageChannel;
  logger: Logger;
  /** Items older than this are not posted any more (queue or auto-share): no flood after an outage. */
  maxAgeMs?: number;
  /** A claim older than this is considered abandoned (worker died mid-post). */
  leaseMs?: number;
  now?: () => Date;
}

const DAY = 24 * 60 * 60 * 1000;
const LEASE_MS = 2 * 60 * 1000;

/** The share channel for an item: its tracker's channel for the type, else the tracker's fallback channel. */
export function shareChannelFor(item: ItemWithGame): string | null {
  const tracker = item.workspaceGame;
  const typed = { stream: tracker.streamChannelId, video: tracker.videoChannelId, clip: tracker.clipChannelId }[item.type];
  return typed ?? tracker.fallbackChannelId;
}

/**
 * Posts coverage to Discord after each cycle: new pending items to the game's moderation channel
 * (with buttons), approved items to the share channel. Every post is claimed first, so overlapping
 * deploys never post twice; a failed post is retried next run.
 */
export class CoveragePublisher {
  constructor(private readonly options: PublisherOptions) {}

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  /** One pass over the queue and the shares. Never throws. */
  async run(): Promise<PublishSummary> {
    const { store, channel, logger } = this.options;
    const now = this.now();
    const since = new Date(now.getTime() - (this.options.maxAgeMs ?? DAY));
    const summary: PublishSummary = { queued: 0, shared: 0, failures: 0 };
    const brokenChannels = new Set<string>(); // one failure per channel per run, not one per item

    try {
      for (const item of await store.listToModerate(since)) {
        const channelId = item.workspaceGame.moderationChannelId!;
        if (brokenChannels.has(channelId) || !(await store.claim(item.id, now, this.lease))) continue;
        try {
          const { messageId } = await channel.send(channelId, moderationMessage(item, item.game.name));
          await store.markModerationPosted(item.id, channelId, messageId);
          summary.queued++;
          logger.info({ game: item.game.name, channel: item.creatorName, item: item.id }, 'coverage queued for moderation');
        } catch (err) {
          summary.failures++;
          brokenChannels.add(channelId);
          await store.release(item.id).catch(() => undefined);
          logger.error({ item: item.id, err: errorMessage(err) }, 'moderation post failed; retrying next cycle');
        }
      }

      for (const item of await store.listToShare(since)) {
        const channelId = shareChannelFor(item);
        if (!channelId || brokenChannels.has(channelId) || !wantsShare(item, policyOf(item))) continue;
        const result = await this.share(item.id);
        if (result === 'shared') summary.shared++;
        if (result === 'failed') {
          summary.failures++;
          brokenChannels.add(channelId);
        }
      }
    } catch (err) {
      summary.failures++;
      logger.error({ err: errorMessage(err) }, 'coverage publishing failed; retrying next cycle');
    }
    return summary;
  }

  private get lease(): number {
    return this.options.leaseMs ?? LEASE_MS;
  }

  /**
   * Shares one approved item now (also used right after "Approve & Share"). Then, for a moderated
   * item, edits its queue message to link the share channel.
   */
  async share(itemId: string): Promise<'shared' | 'skipped' | 'failed'> {
    const { store, channel, logger } = this.options;
    const now = this.now();
    if (!(await store.claim(itemId, now, this.lease))) return 'skipped';
    try {
      const item = await store.get(itemId);
      const channelId = item && shareChannelFor(item);
      if (!item || item.sharedAt || !channelId) {
        await store.release(itemId);
        return 'skipped';
      }
      const { messageId } = await channel.send(channelId, shareMessage(item, item.game.name));
      await store.markShared(item.id, channelId, messageId, now);
      logger.info({ game: item.game.name, channel: item.creatorName, item: item.id, status: item.status }, 'coverage shared');
      if (item.moderationChannelId && item.moderationMessageId) {
        const updated = { ...item, shareChannelId: channelId };
        await channel
          .edit(item.moderationChannelId, item.moderationMessageId, moderatedMessage(updated, item.game.name))
          .catch((err: unknown) => logger.warn({ item: item.id, err: errorMessage(err) }, 'could not link the share in the queue message'));
      }
      return 'shared';
    } catch (err) {
      await store.release(itemId).catch(() => undefined);
      logger.error({ item: itemId, err: errorMessage(err) }, 'share failed; retrying next cycle');
      return 'failed';
    }
  }
}

const policyOf = (item: ItemWithGame) => ({
  autoApproveCategoryMatches: item.workspaceGame.autoApproveCategoryMatches,
  minViewers: item.workspaceGame.minViewers,
});
