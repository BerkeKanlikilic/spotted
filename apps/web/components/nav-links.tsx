'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export function NavLinks({ pending }: { pending: number }) {
  const path = usePathname();
  const t = useTranslations('App.nav');
  const links = [
    { href: '/dashboard', label: t('overview'), count: 0 },
    { href: '/coverage', label: t('coverage'), count: 0 },
    { href: '/moderation', label: t('moderation'), count: pending },
    { href: '/settings', label: t('settings'), count: 0 },
  ];
  return (
    <nav className="flex gap-1 overflow-x-auto" aria-label={t('label')}>
      {links.map((l) => {
        const active = path.startsWith(l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm',
              active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {l.label}
            {l.count > 0 && <span className="rounded-full bg-warning/15 px-1.5 text-xs font-medium text-warning">{l.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
