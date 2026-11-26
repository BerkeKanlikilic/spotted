// LOCAL DEVELOPMENT ONLY: a signed-in session for a throwaway test user (no Discord account), to look
// at dashboard pages in a browser without signing in with Discord. Refuses any non-local database.
//   pnpm dev:session            → prints `better-auth.session_token=<value>` for localhost:3000
import { createHmac, randomBytes } from 'node:crypto';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { placeholderEmail, provisionDiscordUser } from '@spotted/core/storage/users';
import { loadDatabaseUrl } from '../src/config/env.js';

const TEST_DISCORD_ID = '1290000000000000999'; // fake: never a real account's id here
const url = loadDatabaseUrl();
const db = createDb(url, { maxConnections: 1 });
try {
  if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) throw new Error('dev:session only runs against a local database');
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set (.env)');
  const user = await db.user.upsert({
    where: { email: placeholderEmail(TEST_DISCORD_ID) },
    create: { name: 'Local Tester', email: placeholderEmail(TEST_DISCORD_ID) },
    update: {},
  });
  await provisionDiscordUser(db, { userId: user.id, discordId: TEST_DISCORD_ID });
  const token = randomBytes(24).toString('base64url');
  await db.session.create({ data: { userId: user.id, token, expiresAt: new Date(Date.now() + 24 * 3600_000) } });
  // Better Auth's signed cookie: `<token>.<base64 HMAC-SHA256(token, secret)>`.
  const signature = createHmac('sha256', secret).update(token).digest('base64');
  console.log(`better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`);
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
