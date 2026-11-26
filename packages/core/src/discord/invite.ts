// The bot invite of the onboarding wizard: the user's server is preselected, and a signed `state`
// ties the invite back to the workspace and user that asked for it (checked when Discord sends the
// user back). discord.com/developers/docs/topics/oauth2 → Bot Authorization Flow, read 2026-10-19.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { BOT_PERMISSIONS } from './permissions.js';

const STATE_TTL_MS = 30 * 60 * 1000;

export interface InviteState {
  workspaceId: string;
  userId: string;
  guildId: string;
  /** Unix milliseconds. */
  expiresAt: number;
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const sign = (payload: string, secret: string) => createHmac('sha256', `spotted-bot-invite:${secret}`).update(payload).digest('base64url');

/** `payload.signature`; the payload is base64url JSON. */
export function signInviteState(state: Omit<InviteState, 'expiresAt'>, secret: string, now = Date.now()): string {
  const payload = b64url(JSON.stringify({ ...state, expiresAt: now + STATE_TTL_MS }));
  return `${payload}.${sign(payload, secret)}`;
}

/** The state if the signature holds and it hasn't expired; null otherwise. */
export function verifyInviteState(token: string, secret: string, now = Date.now()): InviteState | null {
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as InviteState;
    if (typeof state.expiresAt !== 'number' || state.expiresAt < now) return null;
    if (![state.workspaceId, state.userId, state.guildId].every((v) => typeof v === 'string' && v.length > 0)) return null;
    return state;
  } catch {
    return null;
  }
}

/**
 * Adds the bot to one server with the minimal permissions. With `redirectUri` (registered in the
 * developer portal) Discord sends the user back with `state` and `guild_id`; without it the wizard
 * checks the server itself when the user comes back.
 */
export function botInviteUrl(options: { clientId: string; guildId: string; state?: string; redirectUri?: string }): string {
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', options.clientId);
  url.searchParams.set('scope', 'bot');
  url.searchParams.set('permissions', BOT_PERMISSIONS.toString());
  url.searchParams.set('guild_id', options.guildId);
  url.searchParams.set('disable_guild_select', 'true');
  if (options.redirectUri) {
    url.searchParams.set('redirect_uri', options.redirectUri);
    url.searchParams.set('response_type', 'code');
  }
  if (options.state) url.searchParams.set('state', options.state);
  return url.toString();
}
