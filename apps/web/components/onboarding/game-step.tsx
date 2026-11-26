'use client';
import { Gamepad2, Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { addGameToWorkspace, previewGame, type GamePreview } from '@/app/(app)/onboarding/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Label } from '@/components/ui/input';
import { TagInput } from '@/components/ui/tag-input';

export function GameStep() {
  const t = useTranslations('GameStep');
  const common = useTranslations('Common');
  const router = useRouter();
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<GamePreview | null>(null);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const find = () =>
    start(async () => {
      setError(null);
      const result = await previewGame(input);
      if (!result.ok) return setError(result.error);
      setPreview(result.data);
      setKeywords(result.data.keywords);
      setAliases(result.data.aliases);
    });

  const add = () =>
    start(async () => {
      if (!preview) return;
      setError(null);
      const result = await addGameToWorkspace({ steamAppId: preview.steamAppId, keywords, aliases });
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
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            find();
          }}
        >
          <Input
            aria-label={t('inputLabel')}
            placeholder="https://store.steampowered.com/app/…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={pending || input.trim() === ''}>
            <Search />
            {t('find')}
          </Button>
        </form>
        {error && <Alert variant="error">{error}</Alert>}
        {preview && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              {preview.headerImage ? (
                // eslint-disable-next-line @next/next/no-img-element -- Steam CDN capsule
                <img src={preview.headerImage} alt="" className="w-full rounded-md border sm:w-48" />
              ) : (
                <div className="flex aspect-[460/215] w-full items-center justify-center rounded-md border bg-muted sm:w-48">
                  <Gamepad2 className="size-6 text-muted-foreground" />
                </div>
              )}
              <div>
                <p className="font-semibold">{preview.name}</p>
                <p className="text-xs text-muted-foreground">{common('steam', { id: preview.steamAppId })}</p>
                {preview.note && <p className="mt-1 text-xs text-muted-foreground">{t('demoNote')}</p>}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="keywords">{t('keywords')}</Label>
              <p className="text-xs text-muted-foreground">{t('keywordsHelp')}</p>
              <TagInput id="keywords" value={keywords} onChange={setKeywords} placeholder={t('keywordPlaceholder')} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="aliases">{t('aliases')}</Label>
              <p className="text-xs text-muted-foreground">{t('aliasesHelp')}</p>
              <TagInput id="aliases" value={aliases} onChange={setAliases} placeholder={t('aliasPlaceholder')} />
            </div>
            {preview.generic.length > 0 && (
              <Alert variant="warning">
                {t('generic', { words: preview.generic.join('”, “'), first: preview.generic[0] ?? '' })}
              </Alert>
            )}
            <Button onClick={add} disabled={pending || keywords.length === 0} className="self-start">
              {t('track', { game: preview.name })}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
