import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { HOW_TO, type Readiness } from '@spotted/core/readiness/readiness';
import { Alert } from '@/components/ui/alert';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** The readiness check in plain language: what is covered now and how to get the rest. */
export function ReadinessRows({ name, readiness }: { name: string; readiness: Readiness }) {
  const t = useTranslations('ReadinessStep');
  const { igdb, twitch, kick } = readiness;
  const external = (href: string) => (chunks: ReactNode) => (
    <a href={href} target="_blank" rel="noreferrer">
      {chunks}
    </a>
  );
  const rows: { title: string; variant: 'success' | 'warning' | 'info'; body: ReactNode }[] = [];

  if (twitch.status === 'found') {
    rows.push({ title: 'Twitch', variant: 'success', body: t('twitch.found', { name }) });
  } else {
    rows.push({
      title: 'Twitch',
      variant: twitch.status === 'missing' ? 'warning' : 'info',
      body:
        twitch.status === 'missing'
          ? igdb.status === 'found'
            ? t.rich('twitch.missingOnIgdb', { help: external(HOW_TO.twitch) })
            : t.rich('twitch.missingNoIgdb', { igdb: external(HOW_TO.igdb), help: external(HOW_TO.twitch) })
          : t('twitch.unknown'),
    });
  }

  if (kick.status === 'found') {
    rows.push({ title: 'Kick', variant: 'success', body: t('kick.found', { name }) });
  } else {
    rows.push({
      title: 'Kick',
      variant: kick.status === 'missing' ? 'warning' : 'info',
      body:
        kick.status === 'missing'
          ? t.rich('kick.missing', {
              email: HOW_TO.kickEmail,
              mail: (chunks) => <a href={`mailto:${HOW_TO.kickEmail}`}>{chunks}</a>,
              help: external(HOW_TO.kick),
            })
          : t('kick.unknown'),
    });
  }

  rows.push({
    title: 'YouTube',
    variant: 'success',
    body: t('youtube'),
  });

  return (
    <>
      {rows.map((r) => (
        <Alert key={r.title} variant={r.variant}>
          <span className="font-medium">{r.title}: </span>
          {r.body}
        </Alert>
      ))}
    </>
  );
}

export function ReadinessStep({ name, readiness }: { name: string; readiness: Readiness }) {
  const t = useTranslations('ReadinessStep');
  const common = useTranslations('Common');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title', { name })}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ReadinessRows name={name} readiness={readiness} />
        <Link href="/onboarding" className={buttonVariants({ className: 'self-start' })}>
          {common('continue')}
        </Link>
      </CardContent>
    </Card>
  );
}
