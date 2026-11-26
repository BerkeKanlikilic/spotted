-- CreateTable
CREATE TABLE "SteamCache" (
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SteamCache_pkey" PRIMARY KEY ("key")
);
