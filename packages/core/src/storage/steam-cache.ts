import type { Prisma } from '@spotted/db';
import type { Db } from '@spotted/db';
import type { SteamCacheStore } from '../steam/store.js';

export function createSteamCache(db: Db): SteamCacheStore {
  return {
    get: (key) => db.steamCache.findUnique({ where: { key }, select: { data: true, fetchedAt: true } }),
    set: async (key, data) => {
      const value = data as Prisma.InputJsonValue;
      await db.steamCache.upsert({
        where: { key },
        create: { key, data: value },
        update: { data: value, fetchedAt: new Date() },
      });
    },
  };
}
