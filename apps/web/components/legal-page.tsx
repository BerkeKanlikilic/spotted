import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { siteBody, siteDisplay } from '@/lib/site-fonts';
import { cn } from '@/lib/utils';

/** Privacy and terms: English text for now, marked as a draft until a lawyer has read it. */
export async function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  const t = await getTranslations('Legal');
  const locale = await getLocale();
  return (
    <div className={cn('site site-ink min-h-dvh', siteDisplay.variable, siteBody.variable)}>
      <main className="mx-auto flex max-w-[68ch] flex-col gap-4 px-4 py-10 leading-relaxed sm:px-6 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-bold [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5">
        <Link href="/" className="text-sm text-[var(--site-mist)]">{t('home')}</Link>
        <h1 className="site-display text-4xl text-[var(--sun)]">{title}</h1>
        <p role="note" className="rounded-md bg-[var(--site-deep)] px-3 py-2 text-sm">{t('draft')}</p>
        {locale !== 'en' && <p className="text-sm text-[var(--site-mist)]">{t('englishOnly')}</p>}
        {children}
      </main>
    </div>
  );
}
