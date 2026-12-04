-- AlterTable
ALTER TABLE "TriggerEvent" ADD COLUMN "turnId" TEXT;

-- CreateTable
CREATE TABLE "Turn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agent" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "origin" JSONB NOT NULL,
    "body" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "reply" TEXT,
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_FactoryJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "repo" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "baseBranch" TEXT NOT NULL,
    "workflow" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "maxIterations" INTEGER NOT NULL,
    "setupCommand" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "commits" JSONB NOT NULL DEFAULT [],
    "output" TEXT,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME
);
INSERT INTO "new_FactoryJob" ("baseBranch", "branch", "commits", "createdAt", "error", "finishedAt", "id", "maxIterations", "model", "output", "repo", "setupCommand", "startedAt", "status", "task", "workflow") SELECT "baseBranch", "branch", "commits", "createdAt", "error", "finishedAt", "id", "maxIterations", "model", "output", "repo", "setupCommand", "startedAt", "status", "task", "workflow" FROM "FactoryJob";
DROP TABLE "FactoryJob";
ALTER TABLE "new_FactoryJob" RENAME TO "FactoryJob";
CREATE INDEX "FactoryJob_status_createdAt_idx" ON "FactoryJob"("status", "createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Turn_status_createdAt_idx" ON "Turn"("status", "createdAt");
