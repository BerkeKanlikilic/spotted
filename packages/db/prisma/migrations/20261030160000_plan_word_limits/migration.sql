-- Word list sizes per plan: another game's name must not fit in as a keyword or alias.
ALTER TABLE "Plan" ADD COLUMN "maxKeywords" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "Plan" ADD COLUMN "maxAliases" INTEGER NOT NULL DEFAULT 5;
