// Platform-agnostic coverage rules: what status a new item gets, when it is shared, and the
// moderation actions. Storage persists, notify/ renders; the decisions live here.

export type CoverageStatus = 'pending' | 'approved_shared' | 'approved_silent' | 'rejected' | 'blocked' | 'auto_approved';
export type CoverageType = 'stream' | 'video' | 'clip';
export type CoverageMatchSource = 'category' | 'title' | 'alias' | 'description' | 'steam_link' | 'creator_stream';

export type ModerationAction = 'share' | 'silent' | 'reject' | 'block';

export const ACTION_STATUS: Record<ModerationAction, CoverageStatus> = {
  share: 'approved_shared',
  silent: 'approved_silent',
  reject: 'rejected',
  block: 'blocked',
};

/** Statuses that count as real coverage (stats, shares). */
export const APPROVED: readonly CoverageStatus[] = ['approved_shared', 'approved_silent', 'auto_approved'];

/** Per-game moderation settings (the defaults: category matches are trusted, the rest moderated). */
export interface CoveragePolicy {
  autoApproveCategoryMatches: boolean;
  minViewers: number;
}

/**
 * A new item's status: a blocked source stays blocked (kept, never posted); a category match is
 * auto-approved when the game trusts category matches; everything else — title, alias, description,
 * Steam link — goes to the moderation queue.
 */
export function initialStatus(matchSource: CoverageMatchSource, blocked: boolean, policy: CoveragePolicy): CoverageStatus {
  if (blocked) return 'blocked';
  if (matchSource === 'category' && policy.autoApproveCategoryMatches) return 'auto_approved';
  return 'pending';
}

/** Should an approved item be posted to the share channel (once)? */
export function wantsShare(
  item: { status: CoverageStatus; viewers: number | null; peakViewers: number | null },
  policy: CoveragePolicy,
): boolean {
  if (item.status === 'approved_shared') return true; // a moderator asked for it
  if (item.status !== 'auto_approved') return false;
  return Math.max(item.peakViewers ?? 0, item.viewers ?? 0) >= policy.minViewers;
}

// Button custom ids: "spotted:<action>:<itemId>" (Discord allows 100 characters).
const PREFIX = 'spotted';

export function moderationCustomId(action: ModerationAction, itemId: string): string {
  return `${PREFIX}:${action}:${itemId}`;
}

export function parseModerationCustomId(customId: string): { action: ModerationAction; itemId: string } | null {
  const [prefix, action, itemId, ...rest] = customId.split(':');
  if (prefix !== PREFIX || !itemId || rest.length > 0 || !(action! in ACTION_STATUS)) return null;
  return { action: action as ModerationAction, itemId };
}

/** Who moderated: "discord:<userId>:<name>" for people, "auto" and "rule:<id>" for the worker. */
export interface Actor {
  kind: 'discord';
  id: string;
  name: string;
}

export const actorLabel = (actor: Actor) => `${actor.kind}:${actor.id}:${actor.name}`;
