-- Round 4 phase 3: onboarding (clip share channel, onboardedAt, test items, one workspace per Discord
-- server) and the contract step of the round 3 → workspace migration: the round 3 columns on "Game" and
-- their index go. Safe while the phase 2 worker runs: its Prisma schema no longer maps them.
BEGIN;

-- DropIndex
DROP INDEX "Game_workspaceId_steamAppId_key";

-- AlterTable
ALTER TABLE "CoverageItem" ADD COLUMN     "isTest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Game" DROP COLUMN "aliases",
DROP COLUMN "autoApproveCategoryMatches",
DROP COLUMN "fallbackChannelId",
DROP COLUMN "isActive",
DROP COLUMN "keywords",
DROP COLUMN "minViewers",
DROP COLUMN "mode",
DROP COLUMN "moderationChannelId",
DROP COLUMN "rejectWords",
DROP COLUMN "streamChannelId",
DROP COLUMN "videoChannelId",
DROP COLUMN "workspaceId";

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "onboardedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WorkspaceGame" ADD COLUMN     "clipChannelId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_discordGuildId_key" ON "Workspace"("discordGuildId");

COMMIT;
