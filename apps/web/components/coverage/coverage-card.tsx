import { Clapperboard, Radio, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { CoverageStatus } from '@spotted/core/coverage';
import type { FeedItem } from '@spotted/core/storage/dashboard';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ModerateButtons } from './moderate-buttons';

const PLATFORM_LABEL: Record<string, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };

const STATUS_VARIANT: Record<CoverageStatus, 'default' | 'success' | 'warning' | 'muted' | 'destructive'> = {
  pending: 'warning',
  approved_shared: 'success',
  approved_silent: 'success',
  auto_approved: 'success',
  rejected: 'muted',
  blocked: 'destructive',
};

/** Links come from platform APIs, but a stored URL is never trusted to be http(s). */
const safeUrl = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

export function CoverageCard({ item }: { item: FeedItem }) {
  const t = useTranslations('CoverageCard');
  const status = useTranslations('Status');
  const Icon = { stream: Radio, video: Video, clip: Clapperboard }[item.type];
  const removed = item.apiDataRemovedAt !== null;
  const audience = Math.max(item.viewers ?? 0, item.peakViewers ?? 0);
  const hasAudience = item.viewers !== null || item.peakViewers !== null;
  return (
    <Card className="flex flex-col gap-3 p-3 sm:flex-row">
      <div className="aspect-video w-full shrink-0 overflow-hidden rounded-md bg-muted sm:w-44">
        {item.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- our snapshot, hosted by the platform
          <img src={item.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-muted-foreground">
            <Icon className="size-6" />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={STATUS_VARIANT[item.status]}>{status(item.status)}</Badge>
          <Badge variant="muted">
            <Icon className="size-3" />
            {PLATFORM_LABEL[item.platform] ?? item.platform}
          </Badge>
          {item.language && <Badge variant="muted">{item.language}</Badge>}
          {item.needsModeration && <Badge variant="warning">{t('generic')}</Badge>}
        </div>
        <a href={safeUrl(item.url)} target="_blank" rel="noreferrer noopener" className="line-clamp-2 font-medium break-words hover:underline">
          {removed ? t('removed') : item.title.trim() || t('untitled')}
        </a>
        <p className="text-sm text-muted-foreground">
          {item.creatorName || t('unknownChannel')}
          {hasAudience && ` · ${t(item.type === 'stream' ? 'viewers' : 'views', { count: audience })}`}
          {` · ${item.publishedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(`match.${item.matchSource}`)}
          {item.matchedKeyword && item.matchSource !== 'steam_link' ? ` (“${item.matchedKeyword}”)` : ''}
        </p>
        {item.status === 'pending' && <ModerateButtons itemId={item.id} creator={item.creatorName} />}
      </div>
    </Card>
  );
}
