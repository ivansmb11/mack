-- AlterTable
ALTER TABLE "Usage" ADD COLUMN "ref" TEXT;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Budget" (
    "agentName" TEXT NOT NULL PRIMARY KEY,
    "monthlyTokens" INTEGER,
    "monthlyUsd" REAL,
    "pausedRoutines" JSONB NOT NULL DEFAULT [],
    CONSTRAINT "Budget_agentName_fkey" FOREIGN KEY ("agentName") REFERENCES "Agent" ("name") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Budget" ("agentName", "monthlyTokens", "monthlyUsd") SELECT "agentName", "monthlyTokens", "monthlyUsd" FROM "Budget";
DROP TABLE "Budget";
ALTER TABLE "new_Budget" RENAME TO "Budget";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Usage_ref_key" ON "Usage"("ref");

