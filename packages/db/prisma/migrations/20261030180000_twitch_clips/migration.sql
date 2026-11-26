-- Twitch clips: a coverage type, a match source (clip from an approved stream's time window), and
-- when a game / a stream's window was last checked for clips.
ALTER TYPE "CoverageType" ADD VALUE 'clip';
ALTER TYPE "MatchSource" ADD VALUE 'creator_stream';
ALTER TABLE "Game" ADD COLUMN "clipsCheckedAt" TIMESTAMP(3);
ALTER TABLE "CoverageItem" ADD COLUMN "clipsCheckedAt" TIMESTAMP(3);
