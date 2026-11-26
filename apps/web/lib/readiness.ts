import 'server-only';
import { createReadinessApis } from '@spotted/core/readiness/apis';
import { checkReadiness, type Readiness } from '@spotted/core/readiness/readiness';
import { saveReadiness } from '@spotted/core/storage/games';
import type { Game } from '@spotted/db';
import { db } from './db';
import { webEnv } from './env';

/** Twitch's categories, to spot another game's name in a keyword list (none without credentials). */
export const twitchCatalog = () => createReadinessApis(webEnv()).twitch;

/** Runs the category readiness check now and stores it (IGDB id, categories found, check time). */
export async function runReadiness(game: Game): Promise<Readiness> {
  const readiness = await checkReadiness(game, createReadinessApis(webEnv()));
  await saveReadiness(db(), game.id, readiness, new Date());
  return readiness;
}
