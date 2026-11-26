-- CreateEnum
CREATE TYPE "GameMode" AS ENUM ('alert', 'observe');

-- CreateEnum
CREATE TYPE "MatchSource" AS ENUM ('category', 'title');

-- CreateTable
CREATE TABLE "Game" (
    "id" TEXT NOT NULL,
    "steamAppId" INTEGER,
    "name" TEXT NOT NULL,
    "keywords" TEXT[],
    "mode" "GameMode" NOT NULL DEFAULT 'observe',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "twitchCategoryId" TEXT,
    "kickCategoryId" TEXT,
    "categoryCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Game_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Creator" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "language" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Creator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sighting" (
    "id" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "viewerCount" INTEGER NOT NULL,
    "peakViewers" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "matchSource" "MatchSource" NOT NULL,
    "titleMatches" BOOLEAN NOT NULL,
    "language" TEXT,
    "categoryName" TEXT,
    "thumbnailUrl" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),

    CONSTRAINT "Sighting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Game_steamAppId_key" ON "Game"("steamAppId");

-- CreateIndex
CREATE UNIQUE INDEX "Creator_platform_platformId_key" ON "Creator"("platform", "platformId");

-- CreateIndex
CREATE INDEX "Sighting_gameId_notifiedAt_idx" ON "Sighting"("gameId", "notifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Sighting_platform_streamId_gameId_key" ON "Sighting"("platform", "streamId", "gameId");

-- AddForeignKey
ALTER TABLE "Sighting" ADD CONSTRAINT "Sighting_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sighting" ADD CONSTRAINT "Sighting_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
