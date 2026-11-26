import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { listMemberships, workspaceScope, type MembershipWithWorkspace, type WorkspaceScope } from '@spotted/core/storage/tenant';
import { provisionDiscordUser } from '@spotted/core/storage/users';
import { auth } from './auth';
import { db } from './db';

/** The cookie remembering which of the user's workspaces is open (checked on every request). */
export const WORKSPACE_COOKIE = 'spotted_workspace';

/** The signed-in session (validated against the database), or null. Once per request. */
export const getSession = cache(async () => auth().api.getSession({ headers: await headers() }));

export type SessionUser = NonNullable<Awaited<ReturnType<typeof getSession>>>['user'];

/** The signed-in user; signed-out visitors go to the sign-in page. */
export async function requireUser(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) redirect('/');
  return session.user;
}

export interface WorkspaceContext {
  user: SessionUser;
  /** Every query for the open workspace goes through this (membership already checked). */
  scope: WorkspaceScope;
  workspace: MembershipWithWorkspace['workspace'];
  memberships: MembershipWithWorkspace[];
}

/**
 * The signed-in user and the workspace they have open: the one in the cookie if they belong to it,
 * else their first. A user without one (the sign-in hook failed half-way) is provisioned now.
 */
export const requireWorkspace = cache(async (): Promise<WorkspaceContext> => {
  const user = await requireUser();
  let memberships = await listMemberships(db(), user.id);
  if (memberships.length === 0) {
    const account = await db().account.findFirst({ where: { userId: user.id, providerId: 'discord' } });
    if (!account) redirect('/');
    await provisionDiscordUser(db(), { userId: user.id, discordId: account.accountId });
    memberships = await listMemberships(db(), user.id);
  }
  const wanted = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const open = memberships.find((m) => m.workspaceId === wanted) ?? memberships[0]!;
  const scope = await workspaceScope(db(), user.id, open.workspaceId);
  return { user, scope, workspace: open.workspace, memberships };
});
