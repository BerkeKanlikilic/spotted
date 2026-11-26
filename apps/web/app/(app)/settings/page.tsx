import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { errorMessage } from '@spotted/core/lib/errors';
import { channelChoices, type ChannelChoice } from '@spotted/core/onboarding';
import { ChannelsStep } from '@/components/onboarding/channels-step';
import { BlockList } from '@/components/settings/block-list';
import { BotLanguageForm } from '@/components/settings/language-form';
import { MatchingForm } from '@/components/settings/matching-form';
import { PolicyForm } from '@/components/settings/policy-form';
import { ReadinessPanel } from '@/components/settings/readiness-panel';
import { Alert } from '@/components/ui/alert';
import { discordBot } from '@/lib/discord';
import { requireWorkspace } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('SettingsPage'))('title') };
}

export default async function SettingsPage() {
  const { scope } = await requireWorkspace();
  const [tracker, workspace, rules, limits] = await Promise.all([scope.alertTracker(), scope.workspace(), scope.listBlockRules(), scope.wordLimits()]);
  if (!tracker) redirect('/onboarding');
  const { game } = tracker;
  const t = await getTranslations('SettingsPage');
  const server = workspace.discordGuildName ?? t('yourServer');

  const bot = discordBot();
  let channels: ChannelChoice[] | null = null;
  let channelError: string | null = null;
  if (bot && workspace.discordGuildId) {
    try {
      channels = await channelChoices(bot, workspace.discordGuildId);
    } catch (err) {
      channelError = t('channelsError', { server, error: errorMessage(err) });
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{game.name}</p>
      </div>
      <MatchingForm initial={{ keywords: tracker.keywords, aliases: tracker.aliases, rejectWords: tracker.rejectWords }} limits={limits} />
      <PolicyForm initial={{ minViewers: tracker.minViewers, autoApproveCategoryMatches: tracker.autoApproveCategoryMatches }} />
      <BotLanguageForm initial={workspace.language} />
      {channels ? (
        <ChannelsStep
          guildName={server}
          channels={channels}
          savedHref="/settings"
          current={{
            moderation: tracker.moderationChannelId,
            streams: tracker.streamChannelId,
            videos: tracker.videoChannelId,
            clips: tracker.clipChannelId,
            all: tracker.fallbackChannelId,
          }}
        />
      ) : (
        <Alert variant={channelError ? 'error' : 'info'}>
          {channelError ?? t.rich('connectHint', { link: (chunks) => <Link href="/onboarding?step=discord">{chunks}</Link> })}
        </Alert>
      )}
      <BlockList channels={rules.map((r) => ({ id: r.id, platform: r.platform, name: r.channelName ?? r.channelId ?? t('unknownChannel') }))} />
      <ReadinessPanel
        name={game.name}
        twitch={game.twitchCategoryId !== null}
        kick={game.kickCategoryId !== null}
        checkedAt={game.readinessCheckedAt?.toISOString().slice(0, 16).replace('T', ' ') ?? null}
      />
    </div>
  );
}
