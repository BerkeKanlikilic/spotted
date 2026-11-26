import { describe, expect, it } from 'vitest';
import { useTestDb } from '@spotted/db/testing';
import { createRateLimiter } from '../src/lib/rate-limit.js';
import { accountAgeBlock, provisionDiscordUser, signupsOpen } from '../src/storage/users.js';
import { joinWaitlist } from '../src/storage/waitlist.js';

const t = useTestDb();
const NOW = new Date('2026-10-30T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe('account age guard', () => {
  it('lets an old enough account add a game', () => {
    expect(accountAgeBlock(daysAgo(31), 30, NOW)).toBeNull();
    expect(accountAgeBlock(daysAgo(30), 30, NOW)).toBeNull();
  });

  it('explains when a young account can add a game', () => {
    expect(accountAgeBlock(daysAgo(12), 30, NOW)).toBe('Your Discord account is 12 days old. To keep the free plan fair, accounts need to be 30 days old to add a game. You can add yours in 18 days.');
    expect(accountAgeBlock(daysAgo(29), 30, NOW)).toContain('in 1 day.');
  });

  it('refuses when the age is unknown, and a threshold of 0 turns it off', () => {
    expect(accountAgeBlock(null, 30, NOW)).toMatch(/Sign out and in/);
    expect(accountAgeBlock(daysAgo(1), 0, NOW)).toBeNull();
  });
});

describe('sign-up cap', () => {
  const user = (id: string) => t.db.user.create({ data: { id, name: id, email: `${id}@discord.placeholder.invalid` } });

  it('is open without a cap, and closes at it', async () => {
    await user('a');
    await user('b');
    expect(await signupsOpen(t.db, undefined)).toBe(true);
    expect(await signupsOpen(t.db, 3)).toBe(true);
    expect(await signupsOpen(t.db, 2)).toBe(false);
    expect(await signupsOpen(t.db, 0)).toBe(false);
  });
});

describe('one free game per account', () => {
  it('a second sign-in never creates a second workspace', async () => {
    await t.db.user.create({ data: { id: 'a', name: 'a', email: 'a@discord.placeholder.invalid' } });
    const first = await provisionDiscordUser(t.db, { userId: 'a', discordId: '180000000000000000' });
    const again = await provisionDiscordUser(t.db, { userId: 'a', discordId: '180000000000000000' });
    expect(first.created).not.toBeNull();
    expect(again).toMatchObject({ created: null, workspaceIds: first.workspaceIds });
  });
});

describe('createRateLimiter', () => {
  it('stops a key at the limit, leaves others alone, and resets with the window', () => {
    let at = 0;
    const allow = createRateLimiter({ limit: 2, windowMs: 1000, now: () => at });
    expect([allow('a'), allow('a'), allow('a')]).toEqual([true, true, false]);
    expect(allow('b')).toBe(true);
    at = 1000;
    expect(allow('a')).toBe(true);
  });

  it('never holds more keys than allowed', () => {
    let at = 0;
    const allow = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now: () => at });
    allow('a');
    allow('b');
    at = 10;
    allow('c'); // drops the oldest
    expect(allow('a')).toBe(true); // a was forgotten
    expect(allow('c')).toBe(false); // the newest is still counted
  });
});

describe('waitlist', () => {
  it('keeps one row per address, whatever the case', async () => {
    await joinWaitlist(t.db, 'Dev@Example.com', 'tr');
    await joinWaitlist(t.db, 'dev@example.com ', 'en');
    expect(await t.db.waitlist.findMany({ select: { email: true, language: true } })).toEqual([{ email: 'dev@example.com', language: 'tr' }]);
  });
});
