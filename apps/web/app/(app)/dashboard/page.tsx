import { Gamepad2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { onboardingState } from '@spotted/core/onboarding';
import { DailyChart } from '@/components/daily-chart';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { requireWorkspace } from '@/lib/session';
import { cn } from '@/lib/utils';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('DashboardPage'))('metaTitle') };
}

const RANGES = [7, 30, 90];

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </Card>
  );
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const { scope } = await requireWorkspace();
  const [t, common, format] = await Promise.all([getTranslations('DashboardPage'), getTranslations('Common'), getFormatter()]);
  const fmt = (n: number) => format.number(n);
  const requested = Number((await searchParams).days);
  const days = RANGES.includes(requested) ? requested : 30;
  const to = new Date();
  const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate() - days + 1));
  const [games, setup, stats] = await Promise.all([scope.listTrackers(), onboardingState(scope), scope.stats({ from, to })]);
  if (setup.step === 'game') redirect('/onboarding');
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('lede')}</p>
      </div>
      {setup.step !== 'done' && (
        <Alert variant="info">
          {t.rich('setupUnfinished', { link: (chunks) => <Link href="/onboarding">{chunks}</Link> })}
        </Alert>
      )}
      {games.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('noGameTitle')}</CardTitle>
            <CardDescription>{t('noGameBody')}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {games.map((g) => (
            <Card key={g.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <CardTitle className="flex items-center gap-2">
                    <Gamepad2 className="size-4 text-primary" />
                    {g.game.name}
                  </CardTitle>
                  <Badge variant={g.isActive ? 'success' : 'muted'}>{g.isActive ? t('tracking') : t('paused')}</Badge>
                </div>
                <CardDescription>{g.game.steamAppId ? common('steam', { id: g.game.steamAppId }) : t('noSteam')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2 text-xs">
                <Badge variant={g.game.twitchCategoryId ? 'default' : 'warning'}>
                  Twitch: {g.game.twitchCategoryId ? common('category') : common('titleOnly')}
                </Badge>
                <Badge variant={g.game.kickCategoryId ? 'default' : 'warning'}>
                  Kick: {g.game.kickCategoryId ? common('category') : common('titleOnly')}
                </Badge>
                <Badge variant="muted">YouTube</Badge>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t('approved')}</h2>
          <div className="flex gap-1 text-xs">
            {RANGES.map((r) => (
              <Link key={r} href={`/dashboard?days=${r}`} className={cn('rounded-md px-2 py-1', r === days ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {t('days', { count: r })}
              </Link>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label={t('items')} value={fmt(stats.items)} note={t('itemsNote')} />
          <Stat label={t('peak')} value={fmt(stats.peakViewers)} note={t('peakNote')} />
          <Stat label={t('total')} value={fmt(stats.totalViewers)} note={t('totalNote')} />
        </div>
        <Card className="p-4">
          {stats.items === 0 ? <p className="text-sm text-muted-foreground">{t('noApproved')}</p> : <DailyChart daily={stats.daily} from={from} to={to} />}
        </Card>
        {stats.topCreators.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>{t('topCreators')}</CardTitle>
            </CardHeader>
            <CardContent>
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 font-medium">{t('creator')}</th>
                    <th className="py-1 text-right font-medium">{t('itemsColumn')}</th>
                    <th className="py-1 text-right font-medium">{t('peakColumn')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.topCreators.map((c) => (
                    <tr key={`${c.platform}:${c.url}`} className="border-t">
                      <td className="max-w-0 truncate py-1.5 pr-3">
                        {c.name} <span className="text-xs text-muted-foreground">{c.platform}</span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{c.items}</td>
                      <td className="py-1.5 text-right tabular-nums">{c.peakViewers === null ? '–' : fmt(c.peakViewers)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}
      </section>
    </div>
  );
}
