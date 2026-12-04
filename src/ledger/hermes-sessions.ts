import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

export interface FinishedSession {
  id: string;
  source: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  endedAt: Date;
}

/**
 * Hermes sessions Mack never saw a usage report for: routines (cron) and the helpers a bot delegates to run
 * outside Mack's chat and turn relays, which meter their own `api_server` turns. Only finished sessions are
 * read, so each one's totals are final when Mack stores them.
 */
export function readUnmeteredSessions(profileDir: string): FinishedSession[] {
  const path = join(profileDir, "state.db");
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare(
        `SELECT id, source, model, input_tokens AS inputTokens, output_tokens AS outputTokens, ended_at AS endedAt
         FROM sessions
         WHERE source != 'api_server' AND ended_at IS NOT NULL AND (input_tokens > 0 OR output_tokens > 0)`,
      )
      .all() as { id: string; source: string; model: string | null; inputTokens: number; outputTokens: number; endedAt: number }[];
    return rows.map((r) => ({ ...r, model: r.model ?? "unknown", endedAt: new Date(r.endedAt * 1000) }));
  } finally {
    db.close();
  }
}

export const usageSource = (source: string) => (source === "cron" ? "routine" : source);
