import { NextResponse, type NextRequest } from 'next/server';
import { verifyInviteState } from '@spotted/core/discord/invite';
import { connectGuild } from '@spotted/core/onboarding';
import { discordBot, signedInUserGuilds } from '@/lib/discord';
import { webEnv } from '@/lib/env';
import { userError } from '@/lib/errors';
import { requireWorkspace } from '@/lib/session';

/**
 * Discord sends the user here after they added the bot (the invite's redirect). The signed state
 * must belong to this user and their open workspace, and name the same server; then the server is
 * checked again (they manage it, the bot is in it) before it is linked. `error` carries a key of
 * `Errors.callback` / `Errors.connect` the wizard translates, or an unexpected error's own text.
 */
export async function GET(request: NextRequest) {
  const env = webEnv();
  const back = (query: Record<string, string>) =>
    NextResponse.redirect(new URL(`/onboarding?${new URLSearchParams({ step: 'discord', ...query })}`, env.BETTER_AUTH_URL));
  const params = request.nextUrl.searchParams;
  if (params.get('error')) return back({ error: 'cancelled' });

  const { scope, user } = await requireWorkspace();
  const state = verifyInviteState(params.get('state') ?? '', env.BETTER_AUTH_SECRET);
  const guildId = params.get('guild_id') ?? state?.guildId;
  if (!state || state.userId !== user.id || state.workspaceId !== scope.workspaceId || guildId !== state.guildId) {
    return back({ error: 'expired' });
  }
  const bot = discordBot();
  if (!bot) return back({ error: 'no-bot' });
  try {
    const result = await connectGuild(scope, { guildId: state.guildId, userGuilds: await signedInUserGuilds(user.id), bot });
    return result.ok ? NextResponse.redirect(new URL('/onboarding?connected=1', env.BETTER_AUTH_URL)) : back({ error: result.reason });
  } catch (err) {
    return back({ error: await userError(err) });
  }
}
