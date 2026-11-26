'use client';
import { Bot, ExternalLink, RefreshCw, Server } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { connectServer } from '@/app/(app)/onboarding/actions';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface ServerRow {
  id: string;
  name: string;
  iconUrl: string | null;
  botPresent: boolean;
  /** Bot invite for this server (absent when the bot is already there). */
  inviteUrl: string | null;
}

export function DiscordStep({
  servers,
  linked,
  error: initialError,
  notice,
}: {
  servers: ServerRow[];
  linked: { id: string; name: string } | null;
  error: string | null;
  notice: string | null;
}) {
  const t = useTranslations('DiscordStep');
  const router = useRouter();
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();

  const connect = (guildId: string) =>
    start(async () => {
      setBusy(guildId);
      setError(null);
      const result = await connectServer(guildId);
      setBusy(null);
      if (!result.ok) return setError(result.error);
      router.push('/onboarding');
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && <Alert variant="success">{notice}</Alert>}
        {error && <Alert variant="error">{error}</Alert>}
        {linked && <Alert variant="success">{t.rich('connectedTo', { name: linked.name, b: (chunks) => <span className="font-medium">{chunks}</span> })}</Alert>}
        {servers.length === 0 && !error ? (
          <Alert variant="warning">{t('noServers')}</Alert>
        ) : servers.length === 0 ? null : (
          <ul className="flex flex-col divide-y rounded-md border">
            {servers.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                {s.iconUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- Discord CDN icon
                  <img src={s.iconUrl} alt="" className="size-8 rounded-full" />
                ) : (
                  <span className="flex size-8 items-center justify-center rounded-full bg-muted">
                    <Server className="size-4 text-muted-foreground" />
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                {linked?.id === s.id ? (
                  <Badge variant="success">{t('connected')}</Badge>
                ) : s.botPresent ? (
                  <>
                    <Badge variant="muted">
                      <Bot className="size-3" /> {t('botIn')}
                    </Badge>
                    <Button size="sm" disabled={busy !== null} onClick={() => connect(s.id)}>
                      {busy === s.id ? t('connecting') : t('connect')}
                    </Button>
                  </>
                ) : (
                  <>
                    <a href={s.inviteUrl ?? '#'} className={buttonVariants({ size: 'sm', variant: 'discord' })}>
                      <ExternalLink />
                      {t('addBot')}
                    </a>
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => connect(s.id)} title={t('checkHint')}>
                      <RefreshCw />
                      {busy === s.id ? t('checking') : t('checkAgain')}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
