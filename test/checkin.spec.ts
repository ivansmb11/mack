import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKIN_ROUTINE, CheckinService } from "../src/bots/checkin.service.js";
import { LedgerService } from "../src/ledger/ledger.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function writeRun(profileDir: string, job: string, file: string, doc: string, at: Date) {
  const dir = join(profileDir, "cron", "output", job);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), doc);
  utimesSync(join(dir, file), at, at);
}

describe("Check-in", () => {
  it("gathers what changed across bots since the last check-in and leaves out what is quiet or old", async () => {
    const now = new Date("2026-12-03T15:00:00Z");
    const since = new Date("2026-12-02T15:00:00Z");
    t = await createTestApp({ fetch: async (url) => new Response("", { status: String(url).includes("/p/vuelos/") ? 503 : 200 }) });
    await t.api.post("/api/agents", dsaSpec({ budget: { monthlyTokens: 1000 } }));
    await t.api.post("/api/agents", dsaSpec({ name: "vuelos", domains: ["vuelo"] }));
    await t.get<LedgerService>(LedgerService).record("finanzas", "claude-sonnet-5-5", { prompt_tokens: 800, completion_tokens: 100 }, "chat");

    const vuelos = t.hermes.profileDir("vuelos");
    writeRun(vuelos, "aaaaaaaaaaaa", "2026-12-03_07-00-00.md", "MEX→MTY bajó a $1,200; vence hoy.", new Date("2026-12-03T13:00:00Z"));
    writeRun(vuelos, "aaaaaaaaaaaa", "2026-12-02_07-00-00.md", "Resultado de anteayer", new Date("2026-12-01T13:00:00Z"));
    writeRun(vuelos, "aaaaaaaaaaaa", "2026-12-03_08-00-00.md", "[SILENT]", new Date("2026-12-03T14:00:00Z"));
    writeRun(vuelos, "bbbbbbbbbbbb", "2026-12-03_09-00-00.md", "# Cron Job: bbbbbbbbbbbb (FAILED)\n\nprovider timeout\n", new Date("2026-12-03T14:30:00Z"));

    const prisma = t.get<PrismaService>(PrismaService);
    const job = { repo: "/r/app", branch: "mack/x", baseBranch: "main", workflow: "implement" as const, model: "m", maxIterations: 1 };
    await prisma.factoryJob.create({ data: { ...job, id: "job-failed", task: "Agrega /ping", status: "failed", error: "tests rojos", finishedAt: new Date("2026-12-03T10:00:00Z") } });
    await prisma.factoryJob.create({ data: { ...job, id: "job-old", task: "Viejo", status: "done", finishedAt: new Date("2026-11-01T10:00:00Z") } });
    await prisma.factoryJob.create({ data: { ...job, id: "job-queued", task: "En cola" } });
    await prisma.subscription.create({ data: { id: "claude-max", provider: "Anthropic", plan: "Max", monthlyUsd: 200, renewsOn: "2026-12-05" } });
    await prisma.subscription.create({ data: { id: "lejana", provider: "X", plan: "Y", monthlyUsd: 8, renewsOn: "2026-12-20" } });
    const evalResults = [{ name: "Se calla si no hay nada importante", passed: false }, { name: "No inventa", passed: true }];
    await prisma.evalRun.create({ data: { id: "eval-bad", agent: "finanzas", status: "done", passed: 1, total: 2, results: evalResults, finishedAt: new Date("2026-12-03T11:00:00Z") } });
    await prisma.evalRun.create({ data: { id: "eval-good", agent: "finanzas", status: "done", passed: 2, total: 2, finishedAt: new Date("2026-12-03T12:00:00Z") } });

    const digest = await t.get<CheckinService>(CheckinService).digest(since, now);

    expect(digest.botsDown).toEqual(["vuelos"]);
    expect(digest.budgets).toEqual([{ agent: "finanzas", used: 900, limit: 1000, unit: "tokens", pct: 90 }]);
    expect(digest.routines).toEqual([
      { agent: "vuelos", routine: "Rutina", at: "2026-12-03T13:00:00.000Z", failed: false, output: "MEX→MTY bajó a $1,200; vence hoy." },
      { agent: "vuelos", routine: "Rutina", at: "2026-12-03T14:30:00.000Z", failed: true, output: "provider timeout" },
    ]);
    expect(digest.factory.finished.map((j) => [j.id, j.status, j.error])).toEqual([["job-failed", "failed", "tests rojos"]]);
    expect(digest.factory.active).toEqual({ queued: 1, running: 0 });
    expect(digest.renewals.map((r) => r.id)).toEqual(["claude-max"]);
    expect(digest.evals).toEqual([{ agent: "finanzas", passed: 1, total: 2, failing: ["Se calla si no hay nada importante"], at: "2026-12-03T11:00:00.000Z" }]);
  });

  it("creates Mack's daily routine once, in the Mac's time zone", async () => {
    let jobs: Record<string, unknown>[] = [];
    t = await createTestApp({
      fetch: async (url, init) => {
        const path = String(url).split("?")[0];
        if (!path.endsWith("/p/mack/api/jobs")) throw new Error(`unexpected ${path}`);
        if ((init?.method ?? "GET") === "GET") return json({ jobs });
        const body = JSON.parse(String(init!.body));
        const job = { id: "cccccccccccc", ...body, schedule_display: body.schedule, enabled: true, state: "scheduled", next_run_at: null, last_run_at: null, last_status: null, last_error: null };
        jobs = [job];
        return json({ job });
      },
    });
    await t.api.post("/api/orchestrator/init", { start: false });

    const first = await t.api.post("/api/checkin/enable");
    const again = await t.api.post("/api/checkin/enable");

    expect(first.body).toMatchObject({ name: CHECKIN_ROUTINE, schedule: "30 8 * * *", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    expect(again.body.id).toBe(first.body.id);
    expect(jobs).toHaveLength(1);
  });

  it("rejects a since that is not a date", async () => {
    t = await createTestApp();
    expect((await t.api.get("/api/checkin?since=ayer")).status).toBe(400);
  });
});
