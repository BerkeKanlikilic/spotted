import { auth } from '@/lib/auth';

// Better Auth's endpoints: /api/auth/sign-in/social, /api/auth/callback/discord, sessions, sign-out.
export const GET = (request: Request) => auth().handler(request);
export const POST = (request: Request) => auth().handler(request);
