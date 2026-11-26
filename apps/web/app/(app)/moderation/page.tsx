import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CoverageCard } from '@/components/coverage/coverage-card';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { requireWorkspace } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('ModerationPage'))('title') };
}

export default async function ModerationPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const { scope } = await requireWorkspace();
  const { cursor } = await searchParams;
  const [t, common] = await Promise.all([getTranslations('ModerationPage'), getTranslations('Common')]);
  const [page, total] = await Promise.all([scope.listCoverage({ status: 'pending' }, cursor ? { cursor } : {}), scope.countPending()]);
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">
          {total === 0 ? t('nothing') : t('waiting', { count: total })} {t('lede')}
        </p>
      </div>
      {page.items.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('emptyTitle')}</CardTitle>
            <CardDescription>{t('emptyBody')}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {page.items.map((item) => (
            <CoverageCard key={item.id} item={item} />
          ))}
        </div>
      )}
      {page.nextCursor && (
        <Link href={`/moderation?cursor=${page.nextCursor}`} className={buttonVariants({ variant: 'secondary', className: 'self-center' })}>
          {common('older')}
        </Link>
      )}
    </div>
  );
}
