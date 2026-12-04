import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { BudgetGuard } from "../src/bots/budget-guard.service.js";
import { LedgerService } from "../src/ledger/ledger.service.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

type Session = { id: string; source: string; input: number; output: number; ended: boolean };

function writeSessions(profileDir: string, sessions: Session[]) {
  mkdirSync(profileDir, { recursive: true });
  const db = new Database(join(profileDir, "state.db"));
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT, started_at REAL NOT NULL,
    ended_at REAL, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0)`);
  const insert = db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, ?, 'claude-test', ?, ?, ?, ?)");
  const now = Date.now() / 1000;
  for (const s of sessions) insert.run(s.id, s.source, now - 60, s.ended ? now : null, s.input, s.output);
  db.close();
}

function fakeJobs(initial: { id: string; enabled: boolean }[]) {
  const jobs = new Map(initial.map((j) => [j.id, { ...j }]));
  const actions: string[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/api/jobs")) {
      const list = [...jobs.values()].map((j) => ({ ...j, name: j.id, prompt: "", schedule_display: "cada hora", state: j.enabled ? "scheduled" : "paused", next_run_at: null }));
      return new Response(JSON.stringify({ jobs: list }), { headers: { "content-type": "application/json" } });
    }
    const action = path.match(/\/api\/jobs\/([a-f0-9]{12})\/(pause|resume)$/);
    if (init?.method === "POST" && action) {
      actions.push(`${action[2]} ${action[1]}`);
      jobs.get(action[1])!.enabled = action[2] === "resume";
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  };
  return { fetch, actions };
}

describe("BudgetGuard", () => {
  it("meters finished routine and helper sessions once, leaving Mack's own turns and unfinished sessions out", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec());
    writeSessions(t.hermes.profileDir("finanzas"), [
      { id: "cron_1", source: "cron", input: 100, output: 20, ended: true },
      { id: "sub_1", source: "subagent", input: 50, output: 5, ended: true },
      { id: "api_1", source: "api_server", input: 999, output: 999, ended: true },
      { id: "cron_2", source: "cron", input: 70, output: 7, ended: false },
    ]);
    const guard = t.get<BudgetGuard>(BudgetGuard);
    const ledger = t.get<LedgerService>(LedgerService);

    await guard.sweep();
    await guard.sweep();

    expect((await ledger.monthSpend("finanzas")).tokens).toBe(175);
    const summary = (await t.api.get("/api/ledger/summary")).body;
    expect(summary.perAgent).toEqual([expect.objectContaining({ agent: "finanzas", calls: 2 })]);
  });

  it("pauses a bot's routines once it is over budget and resumes only those when it has room again", async () => {
    const hermes = fakeJobs([
      { id: "aaaaaaaaaaaa", enabled: true },
      { id: "bbbbbbbbbbbb", enabled: false },
    ]);
    t = await createTestApp({ fetch: hermes.fetch });
    await t.api.post("/api/agents", dsaSpec());
    await t.api.put("/api/ledger/budgets/finanzas", { monthlyTokens: 100 });
    writeSessions(t.hermes.profileDir("finanzas"), [{ id: "cron_1", source: "cron", input: 90, output: 30, ended: true }]);
    const guard = t.get<BudgetGuard>(BudgetGuard);

    await guard.sweep();
    expect(hermes.actions).toEqual(["pause aaaaaaaaaaaa"]);
    expect((await t.api.get("/api/ledger/budgets")).body[0].pausedRoutines).toBe(1);

    await guard.sweep();
    expect(hermes.actions).toEqual(["pause aaaaaaaaaaaa"]);

    await t.api.put("/api/ledger/budgets/finanzas", { monthlyTokens: 1000 });
    await guard.sweep();
    expect(hermes.actions).toEqual(["pause aaaaaaaaaaaa", "resume aaaaaaaaaaaa"]);
    expect((await t.api.get("/api/ledger/budgets")).body[0].pausedRoutines).toBe(0);
  });
});
