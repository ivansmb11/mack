import { afterEach, describe, expect, it } from "vitest";
import { DsaService } from "../src/dsa/dsa.service.js";
import { LedgerService } from "../src/ledger/ledger.service.js";
import { createTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

describe("HTTP surface", () => {
  it("requires MACK_TOKEN everywhere except healthz and the dashboard", async () => {
    t = await createTestApp();
    expect((await t.http.get("/healthz")).body).toEqual({ ok: true, domain: "mack.test" });
    expect([200, 503]).toContain((await t.http.get("/")).status);
    expect((await t.http.get("/api/agents")).status).toBe(401);
    expect((await t.http.get("/api/agents").set("authorization", "Bearer wrong")).status).toBe(401);
    expect((await t.http.post("/v1/chat/completions")).status).toBe(401);
    expect((await t.api.get("/api/agents")).status).toBe(200);
  });

  it("refuses a token of the right length in non-ASCII letters instead of crashing the request", async () => {
    t = await createTestApp();
    expect((await t.http.get("/api/agents").set("authorization", `Bearer ${"\u00f1".repeat(64)}`)).status).toBe(401);
  });

  it("takes big bodies only on the chat route, which needs them for attachments", async () => {
    t = await createTestApp();
    const big = { message: "x".repeat(2 * 1024 * 1024) };
    expect((await t.http.post("/hooks/whatever").send(big)).status).toBe(413);
    expect((await t.api.post("/api/agents").send(big)).status).toBe(413);
    expect((await t.api.post("/api/bots/nadie/chat").send(big)).status).not.toBe(413);
  });

  it("/v1 proxies to Mack with its own key and meters usage", async () => {
    let seen: { url: string; auth: string; body: string } | undefined;
    t = await createTestApp({
      fetch: async (url, init) => {
        seen = { url: String(url), auth: (init!.headers as Record<string, string>).authorization, body: init!.body as string };
        return new Response(JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }), {
          headers: { "content-type": "application/json" },
        });
      },
    });
    await t.api.post("/api/orchestrator/init", { start: false });

    const res = await t.api.post("/v1/chat/completions", { model: "mack", messages: [{ role: "user", content: "hola" }] });

    expect(res.status).toBe(200);
    expect(seen!.url).toBe("http://127.0.0.1:8642/p/mack/v1/chat/completions");
    expect(seen!.auth).toBe(`Bearer ${t.get<DsaService>(DsaService).apiKey("mack")}`);
    expect(JSON.parse(seen!.body).messages[0].content).toBe("hola");
    expect((await t.get<LedgerService>(LedgerService).monthSpend("mack")).tokens).toBe(10);
  });

  it("lists budgets for every agent, including ones without usage", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", { name: "viajes", description: "Planeación de viajes", model: { provider: "a", default: "m" }, soul: "Eres el DSA de viajes de Iván.", budget: { monthlyTokens: 500 } });
    const budgets = (await t.api.get("/api/ledger/budgets")).body;
    expect(budgets).toEqual([{ agent: "viajes", kind: "dsa", budget: { monthlyTokens: 500, monthlyUsd: null }, pausedRoutines: 0, spend: { tokens: 0, usd: 0, unpricedTokens: 0 } }]);
  });

  it("serves the DSA templates shipped in the repo", async () => {
    t = await createTestApp();
    const templates = (await t.api.get("/api/templates")).body;
    expect(templates.map((s: { name: string }) => s.name).sort()).toEqual(["dev", "finanzas", "research"]);
    expect(templates.find((s: { name: string }) => s.name === "dev").packs).toEqual(["matt-pocock-engineering", "matt-pocock-thinking"]);
  });
});
