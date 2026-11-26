'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { saveMatching } from '@/app/(app)/settings/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/input';
import { TagInput } from '@/components/ui/tag-input';

interface Lists {
  keywords: string[];
  aliases: string[];
  rejectWords: string[];
}

export function MatchingForm({ initial, limits }: { initial: Lists; limits: { keywords: number; aliases: number } | null }) {
  const t = useTranslations('MatchingForm');
  const common = useTranslations('Common');
  const [lists, setLists] = useState(initial);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (key: keyof Lists) => (value: string[]) => setLists((l) => ({ ...l, [key]: value }));
  const save = () =>
    start(async () => {
      const saved = await saveMatching(lists);
      setResult(saved.ok ? { ok: true, text: t('saved') } : { ok: false, text: saved.error });
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="keywords">{t('keywords')}{limits && ` (${lists.keywords.length}/${limits.keywords})`}</Label>
          <p className="text-xs text-muted-foreground">{t('keywordsHelp')}</p>
          <TagInput id="keywords" value={lists.keywords} onChange={set('keywords')} placeholder={t('keywordPlaceholder')} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="aliases">{t('aliases')}{limits && ` (${lists.aliases.length}/${limits.aliases})`}</Label>
          <p className="text-xs text-muted-foreground">{t('aliasesHelp')}</p>
          <TagInput id="aliases" value={lists.aliases} onChange={set('aliases')} placeholder={t('aliasPlaceholder')} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rejectWords">{t('rejectWords')}</Label>
          <TagInput id="rejectWords" value={lists.rejectWords} onChange={set('rejectWords')} placeholder={t('rejectPlaceholder')} />
        </div>
        {result && <Alert variant={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
        <Button onClick={save} disabled={pending} className="self-start">
          {pending ? common('saving') : t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}
