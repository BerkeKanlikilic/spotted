-- AlterTable
ALTER TABLE "CoverageItem" ADD COLUMN     "apiDataRemovedAt" TIMESTAMP(3),
ADD COLUMN     "apiFetchedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Creator" ADD COLUMN     "rssCheckedAt" TIMESTAMP(3),
ADD COLUMN     "rssWatched" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "youtubeSearchedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ApiQuota" (
    "id" TEXT NOT NULL,
    "searches" INTEGER NOT NULL DEFAULT 0,
    "units" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiQuota_pkey" PRIMARY KEY ("id")
);
