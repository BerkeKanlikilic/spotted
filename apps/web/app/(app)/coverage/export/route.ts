import type { NextRequest } from 'next/server';
import { parseCoverageFilter } from '@/lib/coverage-filter';
import { tooFast, withinLimit } from '@/lib/rate-limit';
import { requireWorkspace } from '@/lib/session';

/** Approved coverage of the open workspace as CSV, under the feed's filters. */
export async function GET(request: NextRequest) {
  const { scope, user } = await requireWorkspace();
  if (!withinLimit(user.id, 'heavy')) return new Response(await tooFast(), { status: 429 });
  const { status: _status, ...filter } = parseCoverageFilter(Object.fromEntries(request.nextUrl.searchParams));
  const csv = await scope.exportCsv(filter);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(`﻿${csv}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="coverage-${date}.csv"`,
      'cache-control': 'private, no-store',
    },
  });
}
