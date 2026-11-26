import { Gamepad2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { guildIconUrl } from '@spotted/core/discord/api';
import { botInviteUrl, signInviteState } from '@spotted/core/discord/invite';
import { errorMessage } from '@spotted/core/lib/errors';
import { accountAgeCheck } from '@spotted/core/storage/users';
import { channelChoices, onboardingState, serverChoices, type ChannelChoice, type OnboardingStep } from '@spotted/core/onboarding';
import { ChannelsStep } from '@/components/onboarding/channels-step';
import { DiscordStep, type ServerRow } from '@/components/onboarding/discord-step';
import { GameStep } from '@/components/onboarding/game-step';
import { ReadinessStep } from '@/components/onboarding/readiness-step';
import { Stepper } from '@/components/onboarding/stepper';
import { TestStep } from '@/components/onboarding/test-step';
import { Alert } from '@/components/ui/alert';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { discordBot, signedInUserGuilds } from '@/lib/discord';
import { webEnv } from '@/lib/env';
import { accountAgeText } from '@/lib/errors';
import { runReadiness } from '@/lib/readiness';
import { requireWorkspace } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('OnboardingPage'))('metaTitle') };
}

const ORDER: OnboardingStep[] = ['game', 'readiness', 'discord', 'channels', 'test', 'done'];

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ step?: string; error?: string; connected?: string }> }) {
  const { scope, user } = await requireWorkspace();
  const state = await onboardingState(scope);
  const params = await searchParams;
  const t = await getTranslations('OnboardingPage');
  const tooNew = accountAgeCheck(user.discordCreatedAt, webEnv().MIN_ACCOUNT_AGE_DAYS);
  const requested = ORDER.includes(params.step as OnboardingStep) ? (params.step as OnboardingStep) : null;
  // A done step can be reopened; a later one can't be skipped to.
  const shown: OnboardingStep =
    requested && requested !== 'done' && ORDER.indexOf(requested) <= ORDER.indexOf(state.step) ? requested : state.step === 'done' ? 'test' : state.step;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('lede')}</p>
      </div>
      <Stepper current={state.step} shown={shown} />
      <StepBody shown={shown} state={state} userId={user.id} workspaceId={scope.workspaceId} params={params} tooNew={tooNew && (await accountAgeText(tooNew))} />
    </div>
  );
}

async function StepBody({
  shown,
  state,
  userId,
  workspaceId,
  params,
  tooNew,
}: {
  shown: OnboardingStep;
  state: Awaited<ReturnType<typeof onboardingState>>;
  userId: string;
  workspaceId: string;
  params: { error?: string; connected?: string };
  tooNew: string | null;
}) {
  const tracker = state.tracker;
  const [t, common, errors] = await Promise.all([getTranslations('OnboardingPage'), getTranslations('Common'), getTranslations('Errors')]);
  if (shown === 'game' || !tracker) {
    if (!tracker) return tooNew ? <Alert variant="warning">{tooNew}</Alert> : <GameStep />;
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Gamepad2 className="size-4 text-primary" />
            {tracker.game.name}
          </CardTitle>
          <CardDescription>
            {tracker.aliases.length > 0
              ? t('trackedWithAliases', { keywords: tracker.keywords.join(', '), aliases: tracker.aliases.join(', ') })
              : t('trackedWith', { keywords: tracker.keywords.join(', ') })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/onboarding" className={buttonVariants()}>
            {common('continue')}
          </Link>
        </CardContent>
      </Card>
    );
  }

  if (shown === 'readiness') return <ReadinessStep name={tracker.game.name} readiness={await runReadiness(tracker.game)} />;

  const bot = discordBot();
  if (!bot) return <Alert variant="error">{t('noBot')}</Alert>;

  if (shown === 'discord') {
    const env = webEnv();
    let servers: ServerRow[] = [];
    let loadError: string | null = null;
    try {
      const [userGuilds, botGuildIds] = await Promise.all([signedInUserGuilds(userId), bot.guildIds()]);
      servers = serverChoices(userGuilds, botGuildIds).map((g) => ({
        id: g.id,
        name: g.name,
        iconUrl: guildIconUrl(g),
        botPresent: g.botPresent,
        inviteUrl: g.botPresent
          ? null
          : botInviteUrl({
              clientId: env.DISCORD_CLIENT_ID,
              guildId: g.id,
              state: signInviteState({ workspaceId, userId, guildId: g.id }, env.BETTER_AUTH_SECRET),
              ...(env.DISCORD_INVITE_REDIRECT === 'on' && { redirectUri: `${env.BETTER_AUTH_URL}/onboarding/discord/callback` }),
            }),
      }));
    } catch (err) {
      loadError = t('serversError', { error: errorMessage(err).replace(/.$/, '') });
    }
    // The invite callback sends a message key; an unexpected error arrives as its own text.
    const callbackKey = [`callback.${params.error}`, `connect.${params.error}`].find((key) => errors.has(key));
    const callbackError = callbackKey ? errors(callbackKey) : params.error;
    return (
      <DiscordStep
        servers={servers}
        linked={state.guild}
        error={callbackError ?? loadError}
        notice={params.connected ? t('connected') : null}
      />
    );
  }

  if (!state.guild) {
    return (
      <Alert variant="warning">
        {t.rich('connectFirst', { link: (chunks) => <Link href="/onboarding?step=discord">{chunks}</Link> })}
      </Alert>
    );
  }

  let channels: ChannelChoice[] = [];
  try {
    channels = await channelChoices(bot, state.guild.id);
  } catch (err) {
    return <Alert variant="error">{t('channelsError', { server: state.guild.name, error: errorMessage(err) })}</Alert>;
  }

  if (shown === 'channels') {
    return (
      <ChannelsStep
        guildName={state.guild.name}
        channels={channels}
        current={{
          moderation: tracker.moderationChannelId,
          streams: tracker.streamChannelId,
          videos: tracker.videoChannelId,
          clips: tracker.clipChannelId,
          all: tracker.fallbackChannelId,
        }}
      />
    );
  }

  return <TestStep channelNames={Object.fromEntries(channels.map((c) => [c.id, c.name]))} done={state.step === 'done'} />;
}
