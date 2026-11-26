import type { Db } from '@spotted/db';

/** Keeps an email for when sign-ups open; leaving it twice changes nothing. Case doesn't matter. */
export async function joinWaitlist(db: Db, email: string, language: string): Promise<void> {
  const address = email.trim().toLowerCase();
  await db.waitlist.upsert({ where: { email: address }, create: { email: address, language }, update: {} });
}
