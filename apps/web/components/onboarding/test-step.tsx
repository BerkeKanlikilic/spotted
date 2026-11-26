'use client';
import { Send } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import type { TestResult } from '@spotted/core/onboarding';
import { sendTest } from '@/app/(app)/onboarding/actions';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function TestStep({ channelNames, done }: { channelNames: Record<string, string>; done: boolean }) {
  const t = useTranslations('TestStep');
  const router = useRouter();
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const name = (id: string) => (channelNames[id] ? `#${channelNames[id]}` : t('aChannel'));

  const send = () =>
    start(async () => {
      setError(null);
      const response = await sendTest();
      if (!response.ok) return setError(response.error);
      setResult(response.data);
      router.refresh();
    });

  const success = result !== null && result.failed.length === 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {result?.sent.map((id) => (
          <Alert key={id} variant="success">
            {t('posted', { channel: name(id) })}
          </Alert>
        ))}
        {result?.failed.map((f) => (
          <Alert key={f.channelId || f.error} variant="error">
            {f.channelId ? `${name(f.channelId)}: ` : ''}
            {f.error}
          </Alert>
        ))}
        {error && <Alert variant="error">{error}</Alert>}
        {(success || done) && (
          <Alert variant="success">{t('done')}</Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={send} disabled={pending} variant={success || done ? 'secondary' : 'default'}>
            <Send />
            {pending ? t('sending') : success || done ? t('again') : t('send')}
          </Button>
          {(success || done) && (
            <Link href="/dashboard" className={buttonVariants()}>
              {t('dashboard')}
            </Link>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
