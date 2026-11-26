import 'server-only';
import { createSteamCache } from '@spotted/core/storage/steam-cache';
import { SteamStore } from '@spotted/core/steam/store';
import { db } from './db';

const g = globalThis as unknown as { cwSteam?: SteamStore };

/** One Steam store client per server process: its 1.6 s spacing and the DB cache are shared. */
export function steam(): SteamStore {
  g.cwSteam ??= new SteamStore({ cache: createSteamCache(db()) });
  return g.cwSteam;
}
