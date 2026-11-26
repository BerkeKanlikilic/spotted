'use client';
import { Search, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, useTransition } from 'react';
import { unblockChannel } from '@/app/(app)/settings/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

export interface BlockedChannel {
  id: string;
  platform: string | null;
  name: string;
}

/** One line on the page however long the list gets: the list itself opens in a dialog with a search. */
export function BlockList({ channels }: { channels: BlockedChannel[] }) {
  const t = useTranslations('BlockList');
  const common = useTranslations('Common');
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const unblock = (id: string) =>
    start(async () => {
      setError(null);
      const result = await unblockChannel(id);
      if (!result.ok) setError(result.error);
    });
  const wanted = query.trim().toLowerCase();
  const shown = channels.filter((c) => c.name.toLowerCase().includes(wanted));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('lede')}</CardDescription>
      </CardHeader>
      <CardContent>
        {channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <Button variant="outline" onClick={() => dialog.current?.showModal()}>
            {t('view', { count: channels.length })}
          </Button>
        )}
        <dialog ref={dialog} aria-label={t('title')} className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border bg-card p-0 text-card-foreground backdrop:bg-black/60">
          <div className="flex max-h-[80dvh] flex-col gap-3 p-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold">{t('dialogTitle', { count: channels.length })}</h3>
              <Button size="icon" variant="ghost" aria-label={common('close')} onClick={() => dialog.current?.close()}>
                <X />
              </Button>
            </div>
            <div className="relative">
              <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden="true" />
              <Input aria-label={t('searchLabel')} placeholder={t('searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {shown.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 border-t py-2 first:border-t-0">
                  <span className="min-w-0 truncate text-sm">
                    {c.name} <span className="text-xs text-muted-foreground">{c.platform}</span>
                  </span>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => unblock(c.id)}>
                    {t('unblock')}
                  </Button>
                </li>
              ))}
              {shown.length === 0 && <li className="py-2 text-sm text-muted-foreground">{t('noMatch', { query })}</li>}
            </ul>
            {error && <Alert variant="error">{error}</Alert>}
          </div>
        </dialog>
      </CardContent>
    </Card>
  );
}
