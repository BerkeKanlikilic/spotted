export const LOCALES = ['en', 'tr'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_COOKIE = 'spotted_locale';
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', tr: 'Türkçe' };

export const isLocale = (value: string | undefined | null): value is Locale => LOCALES.includes(value as Locale);

/** The first language in an Accept-Language header that we have, in the browser's order. */
export function pickLocale(header: string | null): Locale {
  const wanted = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', q] = part.trim().split(';q=');
      return { language: tag.split('-')[0]!.toLowerCase(), q: q === undefined ? 1 : Number(q) };
    })
    .sort((a, b) => b.q - a.q);
  return wanted.find((w) => isLocale(w.language))?.language as Locale | undefined ?? DEFAULT_LOCALE;
}
