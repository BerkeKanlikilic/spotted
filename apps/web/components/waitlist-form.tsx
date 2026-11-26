'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { leaveEmail } from '@/app/actions';

export function WaitlistForm() {
  const t = useTranslations('Waitlist');
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'ok' | 'invalid' | 'slow' | null>(null);
  const [pending, start] = useTransition();
  if (state === 'ok') return <p role="status" className="text-sm">{t('ok')}</p>;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setState(await leaveEmail(email)));
      }}
    >
      <div className="flex gap-2">
        <input
          type="email"
          required
          aria-label={t('label')}
          placeholder={t('placeholder')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="h-10 min-w-0 flex-1 rounded-md border border-white/30 bg-white/10 px-3 text-sm placeholder:text-current/60"
        />
        <button type="submit" disabled={pending} className="h-10 rounded-md bg-[var(--sun)] px-4 text-sm font-semibold text-[var(--ink)] disabled:opacity-50">
          {t('submit')}
        </button>
      </div>
      {state && <p role="alert" className="text-sm">{t(state)}</p>}
      <p className="text-xs">{t('note')}</p>
    </form>
  );
}
