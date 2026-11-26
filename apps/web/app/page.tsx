import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { signupsOpen } from '@spotted/core/storage/users';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { SignInButton } from '@/components/sign-in-button';
import { WaitlistForm } from '@/components/waitlist-form';
import { db } from '@/lib/db';
import { webEnv } from '@/lib/env';
import { getSession } from '@/lib/session';
import { siteBody, siteDisplay } from '@/lib/site-fonts';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: { absolute: (await getTranslations('Home'))('title') } };
}

const ERRORS = new Set(['sign-in', 'access_denied']);
const QUESTIONS = ['free', 'discord', 'category', 'accuracy', 'turkey'] as const;
const CARDS = [
  { key: 'one', platform: 'Twitch', color: '#9146ff' },
  { key: 'two', platform: 'YouTube', color: '#e0264a' },
  { key: 'three', platform: 'Kick', color: '#0f9d58' },
] as const;
const TITLES = ['one', 'two', 'three'] as const;
const BARS = [2, 1, 4, 3, 7, 5, 9, 6, 3, 4];

export default async function HomePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getSession()) redirect('/dashboard');
  const { error } = await searchParams;
  const t = await getTranslations('Home');
  const open = await signupsOpen(db(), webEnv().MAX_USERS);
  const signIn = (
    <div className="flex w-full max-w-md flex-col gap-3">
      {error && <p role="alert" className="rounded-md bg-white/10 px-3 py-2 text-sm">{t(ERRORS.has(error) ? `errors.${error}` : 'errors.other')}</p>}
      {!open && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">{t('closed')}</p>
          <WaitlistForm />
        </div>
      )}
      <SignInButton label={t('startFree')} className="site-cta" />
      <p className="text-sm">{t('scopes')}</p>
    </div>
  );

  return (
    <div className={cn('site', siteDisplay.variable, siteBody.variable)}>
      <div className="site-sun">
        <header className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
          <span className="site-display text-3xl">Spotted</span>
          <div className="flex items-center gap-4">
            <span className="hidden text-sm font-medium sm:inline">{t('byline')}</span>
            <LocaleSwitcher />
          </div>
        </header>

        <main>
          <section className="mx-auto grid max-w-7xl items-center gap-12 px-5 pt-6 pb-20 sm:px-8 lg:grid-cols-[1.15fr_1fr] lg:pt-10 lg:pb-28">
            <div className="flex flex-col items-start gap-8">
              <h1 className="site-display text-[clamp(3.4rem,10.5vw,7.6rem)] leading-none">{t('headline')}</h1>
              <p className="max-w-[44ch] text-xl leading-snug font-medium">{t('lede')}</p>
              {signIn}
            </div>

            <figure className="justify-self-center lg:justify-self-end">
              <div className="site-stack relative w-[min(25rem,calc(100vw-3.5rem))]">
                {CARDS.map((card, i) => (
                  <article key={card.key} className={cn('site-card', `site-card-${i + 1}`)}>
                    <span className="site-chip" style={{ background: card.color }}>{card.platform}</span>
                    <p className="mt-2 text-lg leading-tight font-bold">{t(`cards.${card.key}.title`)}</p>
                    <p className="mt-1 text-sm opacity-70">{t(`cards.${card.key}.meta`)}</p>
                    {i === 0 && (
                      <div className="mt-3 flex gap-2 text-sm font-semibold" aria-hidden="true">
                        <span className="rounded-md bg-[#1f8a4c] px-3 py-1.5 text-white">{t('approve')}</span>
                        <span className="rounded-md bg-white/15 px-3 py-1.5">{t('reject')}</span>
                      </div>
                    )}
                  </article>
                ))}
                <span className="site-stamp" aria-hidden="true">Spotted!</span>
              </div>
              <figcaption className="mt-5 text-center text-sm">{t('sampleNote')}</figcaption>
            </figure>
          </section>
        </main>
      </div>

      <section className="site-ink">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-20 sm:px-8 lg:grid-cols-[1.2fr_1fr] lg:py-28">
          <div className="flex flex-col gap-6">
            <h2 className="site-display text-[clamp(2.5rem,6vw,4.75rem)] leading-[1.06] text-[var(--sun)]">{t('problem.title')}</h2>
            <p className="max-w-[48ch] text-lg">{t('problem.body')}</p>
          </div>
          <ul className="flex flex-col gap-3" aria-label={t('problem.listLabel')}>
            {TITLES.map((key) => (
              <li key={key} className="rounded-lg bg-white/10 px-4 py-3 text-lg font-medium">“{t(`problem.titles.${key}`)}”</li>
            ))}
          </ul>
        </div>
      </section>

      <section className="site-paper">
        <div className="mx-auto max-w-7xl px-5 py-20 sm:px-8 lg:py-28">
          <h2 className="site-display text-[clamp(2.5rem,6vw,4.75rem)] leading-none">{t('how.title')}</h2>
          <ol className="mt-12 grid gap-10 lg:grid-cols-3">
            <li className="flex flex-col gap-3">
              <div className="site-demo items-center justify-start">
                <span className="rounded-md border-2 border-white/30 bg-white/10 px-3 py-2 text-sm">store.steampowered.com/app/…</span>
              </div>
              <h3 className="text-xl font-extrabold">{t('how.step1.title')}</h3>
              <p className="max-w-[38ch]">{t('how.step1.body')}</p>
            </li>
            <li className="flex flex-col gap-3">
              <div className="site-demo flex-col justify-center gap-1 text-sm font-semibold">
                <span>{t('how.channels.moderation')}</span>
                <span>{t('how.channels.streams')}</span>
                <span>{t('how.channels.videos')}</span>
              </div>
              <h3 className="text-xl font-extrabold">{t('how.step2.title')}</h3>
              <p className="max-w-[38ch]">{t('how.step2.body')}</p>
            </li>
            <li className="flex flex-col gap-3">
              <div className="site-demo flex-wrap items-center justify-start gap-2 text-sm font-semibold">
                <span className="rounded-md bg-[#1f8a4c] px-3 py-1.5 text-white">{t('share')}</span>
                <span className="rounded-md bg-[#c22f3a] px-3 py-1.5 text-white">{t('block')}</span>
              </div>
              <h3 className="text-xl font-extrabold">{t('how.step3.title')}</h3>
              <p className="max-w-[38ch]">{t('how.step3.body')}</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="site-ink">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-20 sm:px-8 lg:grid-cols-2 lg:py-28">
          <figure className="order-last rounded-xl bg-white/10 p-5 lg:order-first">
            <div className="flex h-40 items-end gap-2" aria-hidden="true">
              {BARS.map((bar, i) => (
                <span key={i} className="flex-1 rounded-t-md bg-[var(--grape)]" style={{ height: `${bar * 10}%` }} />
              ))}
            </div>
            <figcaption className="mt-3 text-sm">{t('receipts.caption')}</figcaption>
          </figure>
          <div className="flex flex-col gap-6">
            <h2 className="site-display text-[clamp(2.5rem,6vw,4.75rem)] leading-[1.06] text-[var(--sun)]">{t('receipts.title')}</h2>
            <p className="max-w-[48ch] text-lg">{t('receipts.body')}</p>
          </div>
        </div>
      </section>

      <section className="site-paper">
        <div className="mx-auto max-w-3xl px-5 py-20 sm:px-8">
          <h2 className="site-display text-[clamp(2.2rem,5vw,3.5rem)] leading-none">{t('faq.title')}</h2>
          <div className="mt-8 flex flex-col">
            {QUESTIONS.map((q) => (
              <details key={q} className="border-t-2 border-white/15 py-4">
                <summary className="cursor-pointer text-lg font-bold">{t(`faq.${q}.q`)}</summary>
                <p className="mt-2 max-w-[62ch]">{t(`faq.${q}.a`)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="site-sun">
        <div className="mx-auto flex max-w-7xl flex-col items-start gap-7 px-5 py-20 sm:px-8 lg:py-28">
          <h2 className="site-display max-w-[14ch] text-[clamp(3rem,9vw,6.5rem)] leading-[0.95]">{t('cta')}</h2>
          {signIn}
        </div>
        <footer className="mx-auto flex max-w-7xl flex-wrap gap-x-6 gap-y-2 px-5 pb-8 text-sm sm:px-8">
          <span>{t('footer')}</span>
          <Link href="/privacy" className="underline">{t('privacy')}</Link>
          <Link href="/terms" className="underline">{t('terms')}</Link>
        </footer>
      </section>
    </div>
  );
}
