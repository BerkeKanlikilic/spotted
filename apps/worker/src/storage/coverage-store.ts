import type { Db } from '@spotted/db';
import {
  claimItem,
  getItem,
  listToModerate,
  listToShare,
  markModerationPosted,
  markShared,
  moderate,
  releaseItem,
} from '@spotted/core/storage/coverage';
import type { CoverageStore } from '../coverage/publisher.js';

export function createCoverageStore(db: Db): CoverageStore {
  return {
    listToModerate: (since) => listToModerate(db, since),
    listToShare: (since) => listToShare(db, since),
    get: (id) => getItem(db, id),
    claim: (id, now, leaseMs) => claimItem(db, id, now, leaseMs),
    release: (id) => releaseItem(db, id),
    markModerationPosted: (id, channelId, messageId) => markModerationPosted(db, id, channelId, messageId),
    markShared: (id, channelId, messageId, at) => markShared(db, id, channelId, messageId, at),
    moderate: (id, action, actor, now) => moderate(db, id, action, actor, now),
  };
}
