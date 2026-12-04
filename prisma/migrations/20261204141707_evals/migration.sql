-- CreateTable
CREATE TABLE "EvalCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agent" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "framing" TEXT NOT NULL DEFAULT 'chat',
    "instructions" TEXT,
    "prompt" TEXT NOT NULL,
    "checks" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "EvalRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agent" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "passed" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "results" JSONB NOT NULL DEFAULT '[]',
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateIndex
CREATE INDEX "EvalCase_agent_idx" ON "EvalCase"("agent");

-- CreateIndex
CREATE INDEX "EvalRun_agent_startedAt_idx" ON "EvalRun"("agent", "startedAt");
