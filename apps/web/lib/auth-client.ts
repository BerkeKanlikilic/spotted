'use client';
import { createAuthClient } from 'better-auth/react';

/** Browser side of Better Auth (same origin as the dashboard). */
export const authClient = createAuthClient();
