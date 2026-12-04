import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { orchestratorToken } from "../src/auth/orchestrator-policy.js";
import { DsaService } from "../src/dsa/dsa.service.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

const MACK = { authorization: `Bearer ${orchestratorToken("t".repeat(64))}` };

describe("Mack's own token", () => {
  it("does what the MCP bridge needs", async () => {
    t = await createTestApp();
    expect((await t.http.get("/api/agents").set(MACK)).status).toBe(200);
    expect((await t.http.post("/api/agents").set(MACK).send(dsaSpec())).status).toBe(201);
    expect((await t.http.patch("/api/bots/finanzas").set(MACK).send({ computer: "sandbox" })).status).toBe(200);
  });

  it("can't reach routes the bridge doesn't use", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec());
    expect((await t.http.delete("/api/agents/finanzas").set(MACK)).status).toBe(403);
    expect((await t.http.post("/api/bots/finanzas/screen/ticket").set(MACK)).status).toBe(403);
    expect((await t.http.post("/v1/chat/completions").set(MACK).send({})).status).toBe(403);
    expect((await t.http.get("/api/bots/finanzas/approvals").set(MACK)).status).toBe(403);
    expect((await t.http.post("/api/bots/finanzas/runs/run_1/approval").set(MACK).send({ choice: "once" })).status).toBe(403);
  });

  it("can't give a bot Iván's Mac or local MCP servers", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec());
    const onMac = await t.http.patch("/api/bots/finanzas").set(MACK).send({ computer: "mac" });
    expect(onMac.status).toBe(403);
    expect(onMac.body.message).toMatch(/Solo Iván/);
    expect((await t.http.post("/api/agents").set(MACK).send(dsaSpec({ name: "vuelos", computer: "mac" }))).status).toBe(403);
    expect((await t.http.post("/api/agents").set(MACK).send(dsaSpec({ name: "vuelos", mcpServers: { x: { command: "sh" } } }))).status).toBe(403);
    expect((await t.api.patch("/api/bots/finanzas", { computer: "mac" })).status).toBe(200);
  });

  it("can tighten a budget but only Iván can raise or remove it", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec());
    expect((await t.http.put("/api/ledger/budgets/finanzas").set(MACK).send({ monthlyUsd: 10 })).status).toBe(200);
    expect((await t.http.put("/api/ledger/budgets/finanzas").set(MACK).send({ monthlyUsd: 5 })).status).toBe(200);
    expect((await t.http.put("/api/ledger/budgets/finanzas").set(MACK).send({ monthlyUsd: 50 })).status).toBe(403);
    expect((await t.http.put("/api/ledger/budgets/finanzas").set(MACK).send({})).status).toBe(403);
    expect((await t.api.put("/api/ledger/budgets/finanzas", { monthlyUsd: 50 })).status).toBe(200);
  });

  it("replaces the full token an older Mack profile carried", async () => {
    t = await createTestApp();
    await t.api.post("/api/orchestrator/init", { start: false });
    const path = join(t.hermes.profileDir("mack"), "config.yaml");
    const config = parse(readFileSync(path, "utf8"));
    config.mcp_servers.mack.env.MACK_TOKEN = "t".repeat(64);
    writeFileSync(path, stringify(config));

    expect(await t.get<DsaService>(DsaService).syncOrchestratorBridge()).toBe(true);
    expect(parse(readFileSync(path, "utf8")).mcp_servers.mack.env.MACK_TOKEN).toBe(orchestratorToken("t".repeat(64)));
    expect(await t.get<DsaService>(DsaService).syncOrchestratorBridge()).toBe(false);
  });
});
