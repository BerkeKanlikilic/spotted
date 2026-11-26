import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';

// Optimistic only (a cookie exists): every page and server action still checks the session in the
// database (lib/session.ts). Signed-out visitors to the app go to the sign-in page.
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) return NextResponse.redirect(new URL('/', request.url));
  return NextResponse.next();
}

export const config = { matcher: ['/dashboard/:path*', '/coverage/:path*', '/moderation/:path*', '/onboarding/:path*', '/settings/:path*'] };
