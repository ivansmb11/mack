import { afterEach, describe, expect, it } from "vitest";
import { DsaService } from "../src/dsa/dsa.service.js";
import { LedgerService } from "../src/ledger/ledger.service.js";
import { route } from "../src/matrix/route.js";
import { createTestApp, dsaSpec, sessionHermes } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

describe("route", () => {
  const agents = [
    { name: "finanzas", kind: "dsa" as const, domains: ["gastos", "factura", "sat", "estado de cuenta"], createdAt: new Date("2026-01-02") },
    { name: "dev", kind: "dsa" as const, domains: ["bug", "typescript", "factura"], createdAt: new Date("2026-01-01") },
    { name: "mack", kind: "orchestrator" as const, domains: ["gastos"], createdAt: new Date("2026-01-01") },
  ];

  it("matches domains accent- and case-insensitively, phrases weigh double, ignores the orchestrator", () => {
    expect(route("Revisa mis GASTOS y el estado de cuenta", agents)).toMatchObject({ agent: "finanzas", score: 3 });
    expect(route("Hay un bug en el código TypeScript", agents).agent).toBe("dev");
    expect(route("¿Qué opinas del clima?", agents).agent).toBeNull();
    expect(route("Descarga la factura del SAT", agents).candidates.map((c) => c.agent)).toEqual(["finanzas", "dev"]);
  });

  it("breaks ties in favor of the oldest DSA, whatever its name", () => {
    expect(route("Manda la factura", agents).candidates.map((c) => c.agent)).toEqual(["dev", "finanzas"]);
  });
});

describe("Matrix", () => {
  it("runs the task in the DSA's own thread with its own key, auto-routes, and meters usage", async () => {
    const hermes = sessionHermes(() => "listo");
    const calls: { url: string; init?: RequestInit }[] = [];
    t = await createTestApp({
      pricing: { "claude-sonnet-5-5": { inputPerMTok: 1, outputPerMTok: 2 } },
      fetch: async (url, init) => (calls.push({ url: String(url), init }), hermes.fetch(url, init)),
    });
    await t.api.post("/api/agents", dsaSpec());

    const res = await t.api.post("/api/matrix/dispatch", { task: "Resume mis gastos", context: "MXN" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ agent: "finanzas", status: "ok", content: "listo" });
    const chat = calls.find((c) => c.url.endsWith("/chat/stream"))!;
    expect(chat.url).toBe("http://127.0.0.1:8642/p/finanzas/api/sessions/mack-finanzas/chat/stream");
    const key = t.get<DsaService>(DsaService).apiKey("finanzas");
    expect((chat.init!.headers as Record<string, string>).authorization).toBe(`Bearer ${key}`);
    expect(hermes.turns[0]).toMatchObject({ session: "mack-finanzas", author: "Mack" });
    expect(hermes.turns[0].message).toMatch(/^<<origen \{"kind":"matrix","label":"Tarea de Mack","turn":"turn-[0-9a-f]+"\}>>/);
    expect(hermes.turns[0].message).toContain("Contexto de Mack:\nMXN");
    expect(hermes.turns[0].message).toContain("Tarea:\nResume mis gastos");

    const spend = await t.get<LedgerService>(LedgerService).monthSpend("finanzas");
    expect(spend.tokens).toBe(150);
    expect(spend.usd).toBeCloseTo(0.0002, 12);
  });

  it("refuses with 402 once the budget is spent, without calling the DSA", async () => {
    t = await createTestApp({ fetch: async () => expect.fail("must not call the DSA") });
    await t.api.post("/api/agents", dsaSpec({ budget: { monthlyTokens: 100 } }));
    await t.get<LedgerService>(LedgerService).record("finanzas", "m", { prompt_tokens: 90, completion_tokens: 10 }, "test");

    const res = await t.api.post("/api/matrix/dispatch", { task: "gastos", agent: "finanzas" });
    expect(res.status).toBe(402);
    expect(res.body.message).toMatch(/100 \/ 100 tokens/);
  });

  it("takes on work outside a bot's specialties and isolates failures in fanout", async () => {
    const hermes = sessionHermes(({ agent }) => {
      if (agent === "dev") throw new Error("connection refused");
      return "Listo, revisé tu sitio.";
    });
    t = await createTestApp({ fetch: hermes.fetch });
    await t.api.post("/api/agents", dsaSpec());
    await t.api.post("/api/agents", dsaSpec({ name: "dev", domains: ["bug"] }));

    const res = await t.api.post("/api/matrix/fanout", [{ task: "revisa mi sitio web", agent: "finanzas" }, { task: "b", agent: "dev" }]);
    expect(res.body.map((r: { status: string }) => r.status)).toEqual(["ok", "error"]);
    expect(res.body[1].content).toMatch(/connection refused/);
  });

  it("runs one turn at a time per bot, so parallel tasks to the same DSA queue up", async () => {
    let active = 0;
    let peak = 0;
    const slow = sessionHermes(() => "ok");
    t = await createTestApp({
      fetch: async (url, init) => {
        if (!String(url).endsWith("/chat/stream")) return slow.fetch(url, init);
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return slow.fetch(url, init);
      },
    });
    await t.api.post("/api/agents", dsaSpec());

    const res = await t.api.post("/api/matrix/fanout", [{ task: "a", agent: "finanzas" }, { task: "b", agent: "finanzas" }, { task: "c", agent: "finanzas" }]);

    expect(res.body.map((r: { status: string }) => r.status)).toEqual(["ok", "ok", "ok"]);
    expect(peak).toBe(1);
  });
});
