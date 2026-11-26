// Block rules: sources a workspace never wants in its queue again (the Discord "Block" button adds
// them). Rules are per workspace.
//   pnpm block list [--workspace <id>]
//   pnpm block add <platform> <channelId> ["reason"] --workspace <id>
//   pnpm block rm <ruleId> --workspace <id>
import { parseArgs } from 'node:util';
import { createDb } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import { listBlockRules, removeBlockRule } from '@spotted/core/storage/coverage';
import { loadDatabaseUrl } from '../src/config/env.js';

const USAGE = `Usage:
  pnpm block list [--workspace <id>]
  pnpm block add <twitch|kick|youtube> <channelId> ["reason"] --workspace <id>
  pnpm block rm <ruleId> --workspace <id>`;

const { positionals, values } = parseArgs({ allowPositionals: true, options: { workspace: { type: 'string' } } });
const [command, a, b, c] = positionals;
const workspaceId = values.workspace;
const requireWorkspace = () => {
  if (!workspaceId) throw new Error(`Block rules belong to a workspace: pass --workspace <id>\n${USAGE}`);
  return workspaceId;
};
const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  switch (command) {
    case 'list': {
      const workspaces = workspaceId ? [workspaceId] : (await db.workspace.findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })).map((w) => w.id);
      const rules = (await Promise.all(workspaces.map((id) => listBlockRules(db, id)))).flat();
      for (const r of rules) {
        console.log(`${r.id}  ${r.workspaceId}  ${r.platform ?? '-'}  ${r.channelId ?? r.domain ?? '-'}  ${r.channelName ?? ''}  by ${r.createdBy} ${r.createdAt.toISOString().slice(0, 10)}`);
      }
      console.log(`${rules.length} block rules`);
      break;
    }
    case 'add': {
      if (!a || !b || !['twitch', 'kick', 'youtube'].includes(a)) throw new Error(USAGE);
      const ws = requireWorkspace();
      const rule = await db.blockRule.upsert({
        where: { workspaceId_platform_channelId: { workspaceId: ws, platform: a, channelId: b } },
        create: { workspaceId: ws, platform: a, channelId: b, reason: c ?? null, createdBy: 'cli' },
        update: {},
      });
      console.log(`Blocked ${a} channel ${b} (${rule.id}). Future items from it are recorded as blocked, never queued.`);
      break;
    }
    case 'rm': {
      if (!a) throw new Error(USAGE);
      const rule = await removeBlockRule(db, requireWorkspace(), a);
      console.log(rule ? `Removed block of ${rule.platform} ${rule.channelId}` : `No block rule ${a} (see pnpm block list)`);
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
