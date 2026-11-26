// Manage tracked games. A game is global (one per Steam app); each workspace tracks it with its own
// mode, keywords, aliases, reject words and channels. <ref> is a tracker id, a game id or a Steam
// app id; --workspace picks the tracker when several workspaces track the game.
//   pnpm game add --steam <appId> [--workspace <id>] [--keywords "a,b"] [--mode alert|observe]
//   pnpm game list [--workspace <id>]
//   pnpm game disable|enable <ref> [--workspace <id>]
//   pnpm game keyword|alias|reject add|rm <ref> "<text>" [--workspace <id>]
//   pnpm game readiness <ref>   (Twitch / IGDB / Kick category check + next steps; per game)
//   pnpm game channels <ref> [--moderation <channelId>] [--streams <id>] [--videos <id>] [--fallback <id>]
//   pnpm game set <ref> [--mode alert|observe] [--min-viewers <n>] [--auto-approve-category on|off]
import { parseArgs } from 'node:util';
import { createDb, type Db } from '@spotted/db';
import { errorMessage } from '@spotted/core/lib/errors';
import {
  addGame,
  editWordList,
  findGame,
  findTracker,
  listTrackers,
  RESEARCH_WORKSPACE_ID,
  setTrackerActive,
  updateGameSettings,
  type WordList,
} from '@spotted/core/storage/games';
import { genericWarnings, keywordsFor, parseMode, parseSettings, resolveSteamGame } from '../src/admin/games.js';
import { loadDatabaseUrl } from '../src/config/env.js';
import { checkReadiness, describeReadiness } from '@spotted/core/readiness/readiness';
import { createReadinessApis } from '../src/readiness/setup.js';
import { saveReadiness } from '../src/storage/readiness.js';
import { createSteamCache } from '@spotted/core/storage/steam-cache';
import { SteamStore } from '@spotted/core/steam/store';

const USAGE = `Usage (<ref> = tracker id, game id or Steam app id):
  pnpm game add --steam <appId> [--workspace <id>] [--keywords "a,b"] [--mode alert|observe]
  pnpm game list [--workspace <id>]
  pnpm game disable|enable <ref> [--workspace <id>]
  pnpm game keyword|alias|reject add|rm <ref> "<text>" [--workspace <id>]
  pnpm game readiness <ref>
  pnpm game channels <ref> [--moderation <channelId>] [--streams <id>] [--videos <id>] [--fallback <id>] [--workspace <id>]
  pnpm game set <ref> [--mode alert|observe] [--min-viewers <n>] [--auto-approve-category on|off] [--workspace <id>]
Observe games go to the "${RESEARCH_WORKSPACE_ID}" workspace unless --workspace says otherwise; alert games need --workspace.
Channel ids: Discord → Settings → Advanced → Developer Mode, then right-click a channel → Copy Channel ID
(or pnpm discord:channels). "none" clears a channel.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    steam: { type: 'string' },
    workspace: { type: 'string' },
    keywords: { type: 'string' },
    mode: { type: 'string' },
    moderation: { type: 'string' },
    streams: { type: 'string' },
    videos: { type: 'string' },
    fallback: { type: 'string' },
    'min-viewers': { type: 'string' },
    'auto-approve-category': { type: 'string' },
  },
});
const [command, ref] = positionals;

async function requireTracker(db: Db, trackerRef: string | undefined, usage: string) {
  if (!trackerRef) throw new Error(usage);
  const tracker = await findTracker(db, trackerRef, values.workspace);
  if (!tracker) throw new Error(`No tracked game "${trackerRef}"${values.workspace ? ` in workspace ${values.workspace}` : ''} (see pnpm game list)`);
  return tracker;
}

const WORD_LISTS: Record<string, { list: WordList; label: string; what: string }> = {
  keyword: { list: 'keywords', label: 'Keywords', what: 'keyword' },
  alias: { list: 'aliases', label: 'Aliases', what: 'alias' },
  reject: { list: 'rejectWords', label: 'Reject words', what: 'word or phrase' },
};

const db = createDb(loadDatabaseUrl(), { maxConnections: 1 });
try {
  switch (command) {
    case 'add': {
      const appId = Number(values.steam);
      if (!values.steam || !Number.isInteger(appId) || appId <= 0) throw new Error(`--steam <appId> is required\n${USAGE}`);
      const mode = parseMode(values.mode);
      const workspaceId = values.workspace ?? (mode === 'observe' ? RESEARCH_WORKSPACE_ID : undefined);
      if (!workspaceId) throw new Error('An alert game belongs to a workspace: pass --workspace <id>');
      const steam = new SteamStore({ cache: createSteamCache(db) });
      const game = await resolveSteamGame(steam, appId);
      if (game.note) console.log(`Note: ${game.note}`);
      const keywords = keywordsFor(game.name, values.keywords);
      const added = await addGame(db, { steamAppId: game.steamAppId, name: game.name, keywords, mode }, workspaceId);
      console.log(`Added "${added.game.name}" (steam ${added.game.steamAppId}, ${added.mode}) to workspace ${workspaceId} as ${added.id}`);
      console.log(`Keywords: ${added.keywords.join(' | ')}`);
      for (const warning of genericWarnings(added.keywords)) console.log(`Warning: ${warning}`);
      console.log('Categories are looked up by the worker on its next cycle.');
      break;
    }
    case 'list': {
      const trackers = await listTrackers(db, values.workspace);
      const rows = trackers.map((t) => [
        String(t.game.steamAppId ?? '-'),
        t.workspaceId,
        t.mode,
        t.isActive ? 'yes' : 'no',
        t.game.twitchCategoryId ?? '-',
        t.game.kickCategoryId ?? '-',
        String(t.sightings),
        t.game.name,
        t.keywords.join(' | '),
        t.aliases.join(' | ') || '-',
        t.rejectWords.join(' | ') || '-',
        t.id,
      ]);
      const header = ['STEAM', 'WORKSPACE', 'MODE', 'ACTIVE', 'TWITCH', 'KICK', 'SIGHTINGS', 'NAME', 'KEYWORDS', 'ALIASES', 'REJECT', 'ID'];
      const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
      for (const row of [header, ...rows]) console.log(row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd());
      console.log(`\n${trackers.length} tracked games (${trackers.filter((t) => t.isActive).length} active)`);
      break;
    }
    case 'disable':
    case 'enable': {
      const tracker = await requireTracker(db, ref, `pnpm game ${command} <ref> [--workspace <id>]`);
      await setTrackerActive(db, tracker.id, command === 'enable');
      console.log(`${command === 'enable' ? 'Enabled' : 'Disabled'} "${tracker.game.name}" in workspace ${tracker.workspaceId}`);
      break;
    }
    case 'readiness': {
      if (!ref) throw new Error('pnpm game readiness <ref>');
      const game = await findGame(db, ref);
      if (!game) throw new Error(`No game "${ref}" (see pnpm game list)`);
      const apis = createReadinessApis(process.env);
      const readiness = await checkReadiness(game, apis);
      await saveReadiness(db, game.id, readiness, new Date());
      console.log(describeReadiness(game, readiness).join('\n'));
      break;
    }
    case 'channels':
    case 'set': {
      const tracker = await requireTracker(db, ref, `pnpm game ${command} <ref> [options]\n${USAGE}`);
      const settings = parseSettings(command, values);
      if (Object.keys(settings).length === 0) {
        console.log(
          [
            `"${tracker.game.name}" in workspace ${tracker.workspaceId} (${tracker.mode})`,
            `  moderation channel  ${tracker.moderationChannelId ?? '-'}`,
            `  stream shares       ${tracker.streamChannelId ?? '-'}`,
            `  video shares        ${tracker.videoChannelId ?? '-'}`,
            `  fallback channel    ${tracker.fallbackChannelId ?? '-'}`,
            `  min viewers         ${tracker.minViewers}`,
            `  auto-approve category matches  ${tracker.autoApproveCategoryMatches ? 'on' : 'off'}`,
          ].join('\n'),
        );
        break;
      }
      const updated = await updateGameSettings(db, tracker.id, settings);
      console.log(`Updated "${updated.game.name}" (${updated.workspaceId}): ${Object.entries(settings).map(([k, v]) => `${k}=${v ?? 'none'}`).join(', ')}`);
      console.log('The worker picks this up on its next cycle.');
      break;
    }
    case 'keyword':
    case 'alias':
    case 'reject': {
      const { list, label, what } = WORD_LISTS[command]!;
      const [, op, trackerRef, value] = positionals;
      const usage = `pnpm game ${command} add|rm <ref> "<${what}>" [--workspace <id>]`;
      if ((op !== 'add' && op !== 'rm') || !value) throw new Error(usage);
      const tracker = await requireTracker(db, trackerRef, usage);
      const { list: now, changed } = await editWordList(db, tracker.id, list, op, value);
      console.log(
        changed
          ? `${label} of "${tracker.game.name}" (${tracker.workspaceId}): ${now.join(' | ') || '(none)'}`
          : `No change: "${value}" ${op === 'add' ? 'is already' : 'is not'} there`,
      );
      if (command !== 'reject' && op === 'add') for (const warning of genericWarnings([value])) console.log(`Warning: ${warning}`);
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
