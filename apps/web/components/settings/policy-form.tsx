'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { savePolicy } from '@/app/(app)/settings/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Label } from '@/components/ui/input';

export function PolicyForm({ initial }: { initial: { minViewers: number; autoApproveCategoryMatches: boolean } }) {
  const t = useTranslations('PolicyForm');
  const common = useTranslations('Common');
  const [minViewers, setMinViewers] = useState(String(initial.minViewers));
  const [auto, setAuto] = useState(initial.autoApproveCategoryMatches);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const saved = await savePolicy({ minViewers: Number(minViewers), autoApproveCategoryMatches: auto });
      setResult(saved.ok ? { ok: true, text: common('saved') } : { ok: false, text: saved.error });
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="size-4 accent-primary" />
          {t('auto')}
        </label>
        <div className="flex max-w-48 flex-col gap-1.5">
          <Label htmlFor="minViewers">{t('minViewers')}</Label>
          <Input id="minViewers" type="number" min={0} step={1} value={minViewers} onChange={(e) => setMinViewers(e.target.value)} />
        </div>
        {result && <Alert variant={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
        <Button onClick={save} disabled={pending} className="self-start">
          {pending ? common('saving') : t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}
