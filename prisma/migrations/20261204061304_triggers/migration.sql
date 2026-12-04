-- CreateTable
CREATE TABLE "Trigger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agent" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "githubEvents" JSONB NOT NULL DEFAULT [],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastFiredAt" DATETIME,
    CONSTRAINT "Trigger_agent_fkey" FOREIGN KEY ("agent") REFERENCES "Agent" ("name") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TriggerEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "triggerId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "eventName" TEXT,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "runId" INTEGER,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TriggerEvent_triggerId_fkey" FOREIGN KEY ("triggerId") REFERENCES "Trigger" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TriggerRun" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "triggerId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "events" INTEGER NOT NULL,
    "output" TEXT NOT NULL,
    "silent" BOOLEAN NOT NULL,
    "failed" BOOLEAN NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TriggerRun_triggerId_fkey" FOREIGN KEY ("triggerId") REFERENCES "Trigger" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "TriggerEvent_triggerId_status_idx" ON "TriggerEvent"("triggerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TriggerEvent_triggerId_dedupeKey_key" ON "TriggerEvent"("triggerId", "dedupeKey");

-- CreateIndex
CREATE INDEX "TriggerRun_agent_at_idx" ON "TriggerRun"("agent", "at");
