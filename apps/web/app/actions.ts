'use server';
import { cookies, headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { z } from 'zod';
import { joinWaitlist } from '@spotted/core/storage/waitlist';
import { db } from '@/lib/db';
import { isLocale, LOCALE_COOKIE } from '@/lib/locale';
import { withinLimit } from '@/lib/rate-limit';

/** Remembers the visitor's language for a year. */
export async function setLocale(locale: string): Promise<void> {
  if (!isLocale(locale)) return;
  (await cookies()).set(LOCALE_COOKIE, locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
}

const email = z.email().max(254);

/** The sign-up-closed form; visitors have no user id, so the limit is per address. */
export async function leaveEmail(input: string): Promise<'ok' | 'invalid' | 'slow'> {
  const ip = (await headers()).get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  if (!withinLimit(`ip:${ip}`, 'heavy')) return 'slow';
  const parsed = email.safeParse(input.trim());
  if (!parsed.success) return 'invalid';
  await joinWaitlist(db(), parsed.data, await getLocale());
  return 'ok';
}
