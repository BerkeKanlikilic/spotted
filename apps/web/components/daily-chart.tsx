import { useTranslations } from 'next-intl';
import type { CoverageStats } from '@spotted/core/storage/dashboard';

// Checked for colour blindness against the dark card surface. Kick and YouTube, the closest pair
// for red-green vision, never touch: Twitch sits between them in the stack.
const SERIES = [
  { platform: 'kick', label: 'Kick', color: '#10a88f' },
  { platform: 'twitch', label: 'Twitch', color: '#9d6bff' },
  { platform: 'youtube', label: 'YouTube', color: '#e0364f' },
] as const;

/** Every UTC day from `from` to `to`, so quiet days show as gaps. */
function daysBetween(from: Date, to: Date): string[] {
  const days: string[] = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t <= to.getTime(); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/** Approved items per day, stacked by platform. Hovering a day shows its numbers; the table has them all. */
export function DailyChart({ daily, from, to }: { daily: CoverageStats['daily']; from: Date; to: Date }) {
  const t = useTranslations('DailyChart');
  const days = daysBetween(from, to).map((day) => {
    const parts = SERIES.map((s) => ({ ...s, items: daily.find((d) => d.day === day && d.platform === s.platform)?.items ?? 0 })).filter((p) => p.items > 0);
    return { day, parts, total: parts.reduce((sum, p) => sum + p.items, 0) };
  });
  const max = Math.max(1, ...days.map((d) => d.total));
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {SERIES.map((s) => (
          <li key={s.platform} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="flex h-36 items-end border-b" role="img" aria-label={t('label')}>
        {days.map((d) => (
          <div key={d.day} className="group relative flex h-full min-w-0 flex-1 flex-col-reverse items-center gap-0.5 px-px hover:bg-muted/50">
            {d.parts.map((p) => (
              <div key={p.platform} className="w-full max-w-3 rounded-[2px]" style={{ background: p.color, height: `calc(${(p.items / max) * 100}% - 2px)` }} />
            ))}
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 hidden -translate-x-1/2 rounded-md border bg-card px-2 py-1 text-xs whitespace-nowrap shadow-sm group-hover:block">
              <div className="font-medium">{d.day}</div>
              {d.total === 0 ? t('noCoverage') : d.parts.map((p) => <div key={p.platform}>{`${p.label}: ${p.items}`}</div>)}
            </div>
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{days[0]?.day}</span>
        <span>{days.at(-1)?.day}</span>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground">{t('showTable')}</summary>
        <div className="mt-2 max-h-60 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">{t('day')}</th>
                {SERIES.map((s) => (
                  <th key={s.platform} className="py-1 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days
                .filter((d) => d.total > 0)
                .map((d) => (
                  <tr key={d.day} className="border-t">
                    <td className="py-1">{d.day}</td>
                    {SERIES.map((s) => (
                      <td key={s.platform} className="py-1 text-right tabular-nums">
                        {d.parts.find((p) => p.platform === s.platform)?.items ?? 0}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
