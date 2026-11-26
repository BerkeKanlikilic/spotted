-- CreateEnum
CREATE TYPE "CoverageType" AS ENUM ('stream', 'video');

-- CreateEnum
CREATE TYPE "CoverageStatus" AS ENUM ('pending', 'approved_shared', 'approved_silent', 'rejected', 'blocked', 'auto_approved');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MatchSource" ADD VALUE 'description';
ALTER TYPE "MatchSource" ADD VALUE 'steam_link';

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "maxGames" INTEGER NOT NULL,
    "youtubeSearchIntervalHours" INTEGER NOT NULL,
    "sources" TEXT[],

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "discordGuildId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- Seed: the only plan this round, and the single workspace every existing game belongs to.
INSERT INTO "Plan" ("id", "name", "maxGames", "youtubeSearchIntervalHours", "sources")
VALUES ('free', 'Free', 1, 24, ARRAY['twitch', 'kick', 'youtube']);
INSERT INTO "Workspace" ("id", "name", "planId") VALUES ('default', 'Default', 'free');

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "autoApproveCategoryMatches" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "fallbackChannelId" TEXT,
ADD COLUMN     "minViewers" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "moderationChannelId" TEXT,
ADD COLUMN     "streamChannelId" TEXT,
ADD COLUMN     "videoChannelId" TEXT,
ADD COLUMN     "workspaceId" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "Game" ALTER COLUMN "workspaceId" DROP DEFAULT;

-- DropIndex
DROP INDEX "Game_steamAppId_key";



-- CreateTable
CREATE TABLE "CoverageItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "type" "CoverageType" NOT NULL,
    "externalId" TEXT NOT NULL,
    "sightingId" TEXT,
    "creatorId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "creatorName" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "viewers" INTEGER,
    "peakViewers" INTEGER,
    "language" TEXT,
    "categoryName" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "matchSource" "MatchSource" NOT NULL,
    "matchedKeyword" TEXT,
    "needsModeration" BOOLEAN NOT NULL DEFAULT false,
    "status" "CoverageStatus" NOT NULL,
    "moderatedBy" TEXT,
    "moderatedAt" TIMESTAMP(3),
    "moderationChannelId" TEXT,
    "moderationMessageId" TEXT,
    "shareChannelId" TEXT,
    "shareMessageId" TEXT,
    "sharedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoverageItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockRule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" TEXT,
    "channelId" TEXT,
    "domain" TEXT,
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CoverageItem_sightingId_key" ON "CoverageItem"("sightingId");

-- CreateIndex
CREATE INDEX "CoverageItem_status_discoveredAt_idx" ON "CoverageItem"("status", "discoveredAt");

-- CreateIndex
CREATE INDEX "CoverageItem_creatorId_idx" ON "CoverageItem"("creatorId");

-- CreateIndex
CREATE UNIQUE INDEX "CoverageItem_workspaceId_gameId_platform_externalId_key" ON "CoverageItem"("workspaceId", "gameId", "platform", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "BlockRule_workspaceId_platform_channelId_key" ON "BlockRule"("workspaceId", "platform", "channelId");

-- CreateIndex
CREATE UNIQUE INDEX "Game_workspaceId_steamAppId_key" ON "Game"("workspaceId", "steamAppId");

-- AddForeignKey
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Game" ADD CONSTRAINT "Game_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageItem" ADD CONSTRAINT "CoverageItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageItem" ADD CONSTRAINT "CoverageItem_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageItem" ADD CONSTRAINT "CoverageItem_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageItem" ADD CONSTRAINT "CoverageItem_sightingId_fkey" FOREIGN KEY ("sightingId") REFERENCES "Sighting"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockRule" ADD CONSTRAINT "BlockRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backfill: alerts already sent the old way (webhook, no moderation) become shared coverage items.
INSERT INTO "CoverageItem" ("id", "workspaceId", "gameId", "platform", "type", "externalId", "sightingId",
  "creatorId", "url", "title", "creatorName", "thumbnailUrl", "viewers", "peakViewers", "language",
  "categoryName", "publishedAt", "matchSource", "status", "moderatedBy", "moderatedAt", "sharedAt", "discoveredAt")
SELECT 'legacy_' || s."id", g."workspaceId", s."gameId", s."platform", 'stream', s."streamId", s."id",
  s."creatorId", c."url", s."title", c."displayName", s."thumbnailUrl", s."viewerCount", s."peakViewers", s."language",
  s."categoryName", s."startedAt", s."matchSource", 'auto_approved', 'legacy-alert', s."notifiedAt", s."notifiedAt", s."firstSeenAt"
FROM "Sighting" s
JOIN "Game" g ON g."id" = s."gameId"
JOIN "Creator" c ON c."id" = s."creatorId"
WHERE g."mode" = 'alert' AND s."notifiedAt" IS NOT NULL;
