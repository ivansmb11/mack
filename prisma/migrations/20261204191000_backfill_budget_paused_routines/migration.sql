-- SQLite reads the generated DEFAULT [] as an empty identifier, so budgets that existed before the column got no JSON.
UPDATE "Budget" SET "pausedRoutines" = '[]' WHERE "pausedRoutines" IS NULL OR "pausedRoutines" = '';
