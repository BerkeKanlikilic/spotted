'use client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState, useTransition } from 'react';
import type { ChannelChoice } from '@spotted/core/onboarding';
import { saveChannelPicks } from '@/app/(app)/onboarding/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label, Select } from '@/components/ui/input';

export interface CurrentChannels {
  moderation: string | null;
  streams: string | null;
  videos: string | null;
  clips: string | null;
  all: string | null;
}

function ChannelSelect({ id, value, onChange, channels }: { id: string; value: string; onChange: (v: string) => void; channels: ChannelChoice[] }) {
  const t = useTranslations('ChannelsStep');
  const label = (c: ChannelChoice) => `#${c.name}${c.private ? ` ${t('privateTag')}` : ''}${c.missing.length > 0 ? ` — ${t('cantPost')}` : ''}`;
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('choose')}</option>
      {channels.map((c) => (
        <option key={c.id} value={c.id}>
          {label(c)}
        </option>
      ))}
    </Select>
  );
}

export function ChannelsStep({
  guildName,
  channels,
  current,
  savedHref = '/onboarding',
}: {
  guildName: string;
  channels: ChannelChoice[];
  current: CurrentChannels;
  /** Where to go after saving: the wizard's next step, or staying on Settings. */
  savedHref?: string;
}) {
  const t = useTranslations('ChannelsStep');
  const common = useTranslations('Common');
  const router = useRouter();
  const byId = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  // Private channels first for the moderation queue: only moderators should see (and click) its buttons.
  const forModeration = useMemo(() => [...channels].sort((a, b) => Number(b.private) - Number(a.private)), [channels]);
  const [moderation, setModeration] = useState(current.moderation ?? forModeration.find((c) => c.private && c.missing.length === 0)?.id ?? '');
  const [single, setSingle] = useState(current.all !== null || !(current.streams && current.videos && current.clips));
  const [all, setAll] = useState(current.all ?? '');
  const [streams, setStreams] = useState(current.streams ?? '');
  const [videos, setVideos] = useState(current.videos ?? '');
  const [clips, setClips] = useState(current.clips ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const picked = [moderation, ...(single ? [all] : [streams, videos, clips])].filter(Boolean);
  const blocked = [...new Set(picked)].map((id) => byId.get(id)).filter((c): c is ChannelChoice => Boolean(c && c.missing.length > 0));
  const publicModeration = moderation !== '' && byId.get(moderation)?.private === false;
  const complete = moderation !== '' && (single ? all !== '' : streams !== '' && videos !== '' && clips !== '');

  const save = () =>
    start(async () => {
      setError(null);
      const result = await saveChannelPicks(single ? { moderation, all } : { moderation, streams, videos, clips });
      if (!result.ok) return setError(result.error);
      router.push(savedHref);
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title', { server: guildName })}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {channels.length === 0 && <Alert variant="warning">{t('noChannels', { server: guildName })}</Alert>}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="moderation">{t('moderation')}</Label>
          <ChannelSelect id="moderation" value={moderation} onChange={setModeration} channels={forModeration} />
          {publicModeration && (
            <p className="text-xs text-warning">{t('publicWarning')}</p>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} className="size-4 accent-primary" />
          {t('single')}
        </label>
        {single ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="all">{t('share')}</Label>
            <ChannelSelect id="all" value={all} onChange={setAll} channels={channels} />
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ['streams', t('streams'), streams, setStreams],
                ['videos', t('videos'), videos, setVideos],
                ['clips', t('clips'), clips, setClips],
              ] as const
            ).map(([id, text, value, set]) => (
              <div key={id} className="flex flex-col gap-1.5">
                <Label htmlFor={id}>{text}</Label>
                <ChannelSelect id={id} value={value} onChange={set} channels={channels} />
              </div>
            ))}
          </div>
        )}
        {blocked.map((c) => (
          <Alert key={c.id} variant="warning">
            {t.rich('missing', {
              permissions: c.missing.map((p) => t(`permission.${p}`)).join(', '),
              channel: c.name,
              b: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </Alert>
        ))}
        {error && <Alert variant="error">{error}</Alert>}
        <Button onClick={save} disabled={pending || !complete} className="self-start">
          {pending ? common('saving') : t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}
