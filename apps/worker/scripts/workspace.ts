// Workspaces (admin).
//   pnpm workspace list
//   pnpm workspace claim <workspaceId> <discordUserId>   the first sign-in with that Discord id owns it
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { claimWorkspace } from '@spotted/core/storage/users';
import { loadDatabaseUrl } from '../src/config/env.js';

const USAGE = `Usage:
  pnpm workspace list
  pnpm workspace claim <workspaceId> <discordUserId>`;

const [command, a, b] = process.argv.slice(2);
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  switch (command) {
    case 'list': {
      const workspaces = await db.workspace.findMany({
        orderBy: { createdAt: 'asc' },
        include: {
          memberships: { include: { user: { select: { name: true, discordId: true } } } },
          _count: { select: { games: true, coverageItems: true } },
        },
      });
      for (const w of workspaces) {
        const owners = w.memberships.map((m) => `${m.user.name} (${m.role})`).join(', ') || '-';
        const claim = w.claimDiscordId ? `  claim: ${w.claimDiscordId}` : '';
        console.log(`${w.id}  ${w.kind}  "${w.name}"  plan ${w.planId}  ${w._count.games} games  ${w._count.coverageItems} items  members: ${owners}${claim}`);
      }
      console.log(`${workspaces.length} workspaces`);
      break;
    }
    case 'claim': {
      if (!a || !b) throw new Error(USAGE);
      const workspace = await claimWorkspace(db, a, b);
      console.log(`Workspace ${workspace.id} ("${workspace.name}") goes to Discord user ${b} at their first sign-in.`);
      break;
    }
    default:
      console.log(USAGE);
      if (command) process.exitCode = 1;
  }
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
