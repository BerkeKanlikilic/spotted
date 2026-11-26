import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Railway's health check: the server answers and the database is reachable. */
export async function GET() {
  try {
    await db().$queryRaw`SELECT 1`;
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
