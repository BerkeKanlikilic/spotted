import { describe, expect, it } from 'vitest';
import { isLocale, pickLocale } from '../lib/locale';

describe('pickLocale', () => {
  it('takes the first language we have, in the browser’s order', () => {
    expect(pickLocale('tr-TR,tr;q=0.9,en-US;q=0.8')).toBe('tr');
    expect(pickLocale('de-DE,de;q=0.9,tr;q=0.8,en;q=0.7')).toBe('tr');
    expect(pickLocale('en-GB,tr;q=0.5')).toBe('en');
  });

  it('honours q values over position', () => {
    expect(pickLocale('en;q=0.5,tr;q=0.9')).toBe('tr');
  });

  it('falls back to English', () => {
    expect(pickLocale(null)).toBe('en');
    expect(pickLocale('')).toBe('en');
    expect(pickLocale('de,fr;q=0.8')).toBe('en');
  });
});

describe('isLocale', () => {
  it('knows only our locales', () => {
    expect(isLocale('tr')).toBe(true);
    expect(isLocale('de')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
  });
});
