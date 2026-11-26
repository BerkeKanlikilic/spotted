import { Download } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CoverageCard } from '@/components/coverage/coverage-card';
import { CoverageFilters } from '@/components/coverage/filters';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { filterQuery, parseCoverageFilter, type SearchParams } from '@/lib/coverage-filter';
import { requireWorkspace } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('CoveragePage'))('title') };
}

export default async function CoveragePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { scope } = await requireWorkspace();
  const [t, common] = await Promise.all([getTranslations('CoveragePage'), getTranslations('Common')]);
  const params = await searchParams;
  const cursor = typeof params.cursor === 'string' ? params.cursor : undefined;
  const [games, page] = await Promise.all([scope.listTrackers(), scope.listCoverage(parseCoverageFilter(params), cursor ? { cursor } : {})]);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('lede')}</p>
        </div>
        <a href={`/coverage/export?${filterQuery(params)}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          <Download />
          {t('export')}
        </a>
      </div>
      <CoverageFilters params={params} games={games} />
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
        <Link href={`/coverage?${filterQuery(params, { cursor: page.nextCursor })}`} className={buttonVariants({ variant: 'secondary', className: 'self-center' })}>
          {common('older')}
        </Link>
      )}
    </div>
  );
}
