-- The language of what the bot posts for a workspace, and emails left while sign-ups are closed.
ALTER TABLE "Workspace" ADD COLUMN "language" TEXT NOT NULL DEFAULT 'en';

CREATE TABLE "Waitlist" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Waitlist_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Waitlist_email_key" ON "Waitlist"("email");
