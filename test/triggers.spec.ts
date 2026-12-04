import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { LedgerService } from "../src/ledger/ledger.service.js";
import { compactPayload } from "../src/triggers/payload.js";
import { TriggersService } from "../src/triggers/triggers.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { createTestApp, dsaSpec, sessionHermes } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

async function setup(reply: (prompt: { system: string; task: string }) => string = () => "[SILENT]") {
  const turns: { system: string; task: string }[] = [];
  const hermes = sessionHermes(({ message }) => {
    const turn = { system: message, task: message };
    turns.push(turn);
    return reply(turn);
  });
  t = await createTestApp({ fetch: hermes.fetch });
  await t.api.post("/api/agents", dsaSpec({ name: "dev", domains: ["bug"] }));
  const triggers = t.get<TriggersService>(TriggersService);
  triggers.batchWindowMs = 60_000;
  return { turns, triggers, hermes };
}

const hook = (id: string) => t.http.post(`/hooks/${id}`).set("content-type", "application/json");

describe("Triggers", () => {
  it("authenticates webhook senders with the trigger's own secret, not MACK_TOKEN", async () => {
    await setup();
    const trigger = (await t.api.post("/api/bots/dev/triggers", { name: "Alertas", instructions: "Avísame si algo se cae" })).body;

    expect(trigger.url).toBe(`https://mack.test/hooks/${trigger.id}`);
    expect((await hook(trigger.id).send({ a: 1 })).status).toBe(401);
    expect((await hook(trigger.id).set("authorization", `Bearer ${"t".repeat(64)}`).send({ a: 1 })).status).toBe(401);
    expect((await hook(trigger.id).set("authorization", `Bearer ${trigger.secret}`).send({ a: 1 })).status).toBe(202);
    expect((await hook("nope").set("authorization", `Bearer ${trigger.secret}`).send({})).status).toBe(404);

    await t.http.patch(`/api/bots/dev/triggers/${trigger.id}`).set("authorization", `Bearer ${"t".repeat(64)}`).send({ enabled: false });
    expect((await hook(trigger.id).set("authorization", `Bearer ${trigger.secret}`).send({ a: 2 })).status).toBe(404);
  });

  it("verifies GitHub signatures, drops redeliveries and filters events", async () => {
    const { triggers } = await setup();
    const trigger = (await t.api.post("/api/bots/dev/triggers", { name: "PRs", kind: "github", instructions: "Resume PRs", githubEvents: ["pull_request"] })).body;
    const body = JSON.stringify({ action: "opened", pull_request: { title: "Agrega /ping", html_url: "https://x" } });
    const sign = (b: string) => `sha256=${createHmac("sha256", trigger.secret).update(b).digest("hex")}`;
    const deliver = (event: string, delivery: string, signature = sign(body)) =>
      hook(trigger.id).set("x-github-event", event).set("x-github-delivery", delivery).set("x-hub-signature-256", signature).send(body);

    expect((await deliver("pull_request", "d1", "sha256=bad")).status).toBe(403);
    expect((await deliver("pull_request", "d1")).body).toMatchObject({ status: "accepted" });
    expect((await deliver("pull_request", "d1")).body).toMatchObject({ status: "duplicate" });
    expect((await deliver("issues", "d2")).body).toMatchObject({ status: "ignored" });
    expect((await deliver("ping", "d3")).body).toMatchObject({ status: "ignored" });

    const pending = await t.get<PrismaService>(PrismaService).triggerEvent.findMany({ where: { status: "pending" } });
    expect(pending).toHaveLength(1);
    expect(pending[0].payload).not.toContain("html_url");
    await triggers.flush(trigger.id);
  });

  it("runs the bot once per batch, framed as untrusted data, and hides silent answers from the chat", async () => {
    let answer = "[SILENT]";
    const { turns, triggers } = await setup(() => answer);
    const trigger = (await t.api.post("/api/bots/dev/triggers", { name: "Errores", instructions: "Avísame solo de errores en producción" })).body;
    const send = (payload: object) => t.api.post(`/api/bots/dev/triggers/${trigger.id}/test`, { payload });

    await send({ level: "warn", msg: "lento" });
    await send({ level: "warn", msg: "lento otra vez" });
    await triggers.flush(trigger.id);
    expect(turns).toHaveLength(1);
    expect(turns[0].system).toContain("Avísame solo de errores en producción");
    expect(turns[0].system).toContain("DATOS de terceros");
    expect(turns[0].task).toContain("Evento 2");
    expect(turns[0].task).toMatch(/^<<origen \{"kind":"trigger","id":"[^"]+","label":"⚡ Errores","turn":"turn-[0-9a-f]+"\}>>/);
    expect(await triggers.posts("dev")).toEqual([]);

    answer = "Se cayó el checkout en producción.";
    await send({ level: "error", msg: "checkout 500" });
    await triggers.flush(trigger.id);
    const posts = await triggers.posts("dev");
    expect(posts).toMatchObject([{ output: "Se cayó el checkout en producción.", failed: false, routine: { name: "⚡ Errores" } }]);

    const usage = await t.get<PrismaService>(PrismaService).usage.findMany({ where: { agent: "dev" } });
    expect(usage.map((u) => u.source)).toEqual(["trigger", "trigger"]);
  });

  it("records a failed run instead of losing the events when the bot is over budget", async () => {
    const { turns, triggers } = await setup();
    expect((await t.api.put("/api/ledger/budgets/dev", { monthlyTokens: 10 })).status).toBe(200);
    await t.get<LedgerService>(LedgerService).record("dev", "m", { prompt_tokens: 10, completion_tokens: 0 }, "chat");
    const trigger = (await t.api.post("/api/bots/dev/triggers", { name: "X", instructions: "Y" })).body;
    await t.api.post(`/api/bots/dev/triggers/${trigger.id}/test`, { payload: {} });
    await triggers.flush(trigger.id);

    expect(turns).toHaveLength(0);
    expect(await triggers.posts("dev")).toMatchObject([{ failed: true }]);
    const events = await t.get<PrismaService>(PrismaService).triggerEvent.findMany();
    expect(events.map((e) => e.status)).toEqual(["failed"]);
  });
});

describe("compactPayload", () => {
  it("drops API links and ids a bot never reads, and clips huge bodies", () => {
    expect(compactPayload({ title: "x", url: "u", html_url: "h", node_id: "n", user: { login: "ivan", avatar_url: "a" }, body: null })).toBe(
      '{"title":"x","user":{"login":"ivan"}}',
    );
    expect(compactPayload({ big: "a".repeat(10_000) }).endsWith("…[recortado]")).toBe(true);
  });
});
