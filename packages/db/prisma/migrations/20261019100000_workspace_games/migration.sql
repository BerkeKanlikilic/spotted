-- Round 4 phase 1: games are global, tracking is per workspace (WorkspaceGame); users + memberships.
-- Expand step of expand/contract: the round 3 columns on "Game" stay (unused by the new code) so the
-- previous worker keeps running while a deploy switches over, and "CoverageItem"."workspaceGameId"
-- is nullable for now. The next migration backfills it, makes it required and drops those columns.
-- One transaction: a failure leaves the database as it was. Every data step is guarded, so the
-- statements are safe to re-run by hand.
BEGIN;

-- CreateEnum
CREATE TYPE "WorkspaceKind" AS ENUM ('personal', 'research');

-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('owner', 'member');

-- DropForeignKey
ALTER TABLE "Game" DROP CONSTRAINT "Game_workspaceId_fkey";

-- DropIndex
DROP INDEX "CoverageItem_sightingId_key";

-- AlterTable
ALTER TABLE "CoverageItem" ADD COLUMN     "workspaceGameId" TEXT;

-- AlterTable
ALTER TABLE "Game" ALTER COLUMN "keywords" SET DEFAULT ARRAY[]::TEXT[],
ALTER COLUMN "workspaceId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "discordGuildName" TEXT,
ADD COLUMN     "kind" "WorkspaceKind" NOT NULL DEFAULT 'personal';

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "avatar" TEXT,
    "discordCreatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Membership" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "role" "MemberRole" NOT NULL DEFAULT 'owner',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceGame" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "keywords" TEXT[],
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rejectWords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mode" "GameMode" NOT NULL DEFAULT 'observe',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "moderationChannelId" TEXT,
    "streamChannelId" TEXT,
    "videoChannelId" TEXT,
    "fallbackChannelId" TEXT,
    "minViewers" INTEGER NOT NULL DEFAULT 0,
    "autoApproveCategoryMatches" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceGame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_discordId_key" ON "User"("discordId");

-- CreateIndex
CREATE INDEX "Membership_workspaceId_idx" ON "Membership"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Membership_userId_workspaceId_key" ON "Membership"("userId", "workspaceId");

-- CreateIndex
CREATE INDEX "WorkspaceGame_gameId_idx" ON "WorkspaceGame"("gameId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceGame_workspaceId_gameId_key" ON "WorkspaceGame"("workspaceId", "gameId");

-- CreateIndex
CREATE INDEX "CoverageItem_sightingId_idx" ON "CoverageItem"("sightingId");

-- CreateIndex
CREATE INDEX "CoverageItem_workspaceGameId_idx" ON "CoverageItem"("workspaceGameId");

-- CreateIndex
CREATE UNIQUE INDEX "Game_steamAppId_key" ON "Game"("steamAppId");

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceGame" ADD CONSTRAINT "WorkspaceGame_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceGame" ADD CONSTRAINT "WorkspaceGame_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoverageItem" ADD CONSTRAINT "CoverageItem_workspaceGameId_fkey" FOREIGN KEY ("workspaceGameId") REFERENCES "WorkspaceGame"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Data: the internal research workspace takes the observe watchlist; alert games stay in their
-- workspace ("default" = the owner's workspace, with its alert game, block rules and moderation).
INSERT INTO "Workspace" ("id", "name", "kind", "planId")
VALUES ('research', 'Research', 'research', 'free')
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "WorkspaceGame" ("id", "workspaceId", "gameId", "keywords", "aliases", "rejectWords", "mode", "isActive",
  "moderationChannelId", "streamChannelId", "videoChannelId", "fallbackChannelId", "minViewers",
  "autoApproveCategoryMatches", "createdAt")
SELECT 'wg_' || g."id", CASE WHEN g."mode" = 'alert' THEN g."workspaceId" ELSE 'research' END, g."id",
  g."keywords", g."aliases", g."rejectWords", g."mode", g."isActive",
  g."moderationChannelId", g."streamChannelId", g."videoChannelId", g."fallbackChannelId", g."minViewers",
  g."autoApproveCategoryMatches", g."createdAt"
FROM "Game" g
WHERE g."workspaceId" IS NOT NULL
ON CONFLICT ("workspaceId", "gameId") DO NOTHING;

-- Each game has exactly one tracker at this point, so every item maps to it (observe games' items
-- move to the research workspace with their game).
UPDATE "CoverageItem" c
SET "workspaceGameId" = wg."id", "workspaceId" = wg."workspaceId"
FROM "WorkspaceGame" wg
WHERE wg."gameId" = c."gameId" AND c."workspaceGameId" IS NULL;

COMMIT;
