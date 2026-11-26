'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import type { Readiness } from '@spotted/core/readiness/readiness';
import { recheckReadiness } from '@/app/(app)/settings/actions';
import { ReadinessRows } from '@/components/onboarding/readiness-step';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** What we know from the last check; "Re-check now" asks Twitch, IGDB and Kick again. */
export function ReadinessPanel({ name, twitch, kick, checkedAt }: { name: string; twitch: boolean; kick: boolean; checkedAt: string | null }) {
  const t = useTranslations('ReadinessPanel');
  const common = useTranslations('Common');
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const recheck = () =>
    start(async () => {
      setError(null);
      const result = await recheckReadiness();
      if (result.ok) setReadiness(result.data);
      else setError(result.error);
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{checkedAt ? t('lastChecked', { time: checkedAt }) : t('notChecked')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Badge variant={twitch ? 'success' : 'warning'}>Twitch: {twitch ? common('category') : common('titleOnly')}</Badge>
          <Badge variant={kick ? 'success' : 'warning'}>Kick: {kick ? common('category') : common('titleOnly')}</Badge>
        </div>
        {readiness && <ReadinessRows name={name} readiness={readiness} />}
        {error && <Alert variant="error">{error}</Alert>}
        <Button variant="secondary" onClick={recheck} disabled={pending} className="self-start">
          {pending ? t('checking') : t('recheck')}
        </Button>
      </CardContent>
    </Card>
  );
}
