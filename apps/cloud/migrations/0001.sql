-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "recorded" TEXT NOT NULL,
    "duration" REAL NOT NULL,
    "audioPath" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "segmentsJson" TEXT NOT NULL,
    "suggestionsJson" TEXT,
    "sourceStamp" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "AgendaTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT,
    "createdAt" TEXT,
    "completedAt" TEXT,
    "position" INTEGER NOT NULL
);

-- CreateTable
CREATE TABLE "Speaker" (
    "conversationId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    PRIMARY KEY ("conversationId", "label")
);

-- CreateTable
CREATE TABLE "ImportState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "digest" TEXT NOT NULL,
    "verifiedAt" TEXT NOT NULL
);

-- CreateIndex
CREATE INDEX "Conversation_recorded_idx" ON "Conversation"("recorded");
