-- AlterEnum
ALTER TYPE "MatchSource" ADD VALUE 'alias';

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "rejectWords" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Sighting" ADD COLUMN     "titles" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Backfill: rows recorded before titles were kept hold their first title only.
UPDATE "Sighting" SET "titles" = ARRAY["title"];
