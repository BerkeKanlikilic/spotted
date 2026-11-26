'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { saveLanguage } from '@/app/(app)/settings/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label, Select } from '@/components/ui/input';
import { LOCALE_NAMES, LOCALES } from '@/lib/locale';

/** What the bot writes in; the dashboard's own language is each visitor's choice. */
export function BotLanguageForm({ initial }: { initial: string }) {
  const t = useTranslations('BotLanguageForm');
  const common = useTranslations('Common');
  const [language, setLanguage] = useState(initial);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const saved = await saveLanguage(language);
      setResult(saved.ok ? { ok: true, text: common('saved') } : { ok: false, text: saved.error });
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex max-w-48 flex-col gap-1.5">
          <Label htmlFor="botLanguage">{t('label')}</Label>
          <Select id="botLanguage" value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LOCALES.map((l) => (
              <option key={l} value={l}>
                {LOCALE_NAMES[l]}
              </option>
            ))}
          </Select>
        </div>
        {result && <Alert variant={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
        <Button onClick={save} disabled={pending} className="self-start">
          {pending ? common('saving') : t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}
