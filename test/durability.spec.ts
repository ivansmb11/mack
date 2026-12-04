import { afterEach, describe, expect, it } from "vitest";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ThreadsService } from "../src/threads/threads.service.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

type Row = { role: string; content: string; tool_calls?: unknown[] | null; timestamp: number };
type ChatBehavior = "ok" | "down" | "drop-after-receiving";

/**
 * A Hermes stand-in that keeps each bot's thread, so tests can see what landed in it, and can fail the way a
 * restarting gateway does: refuse the connection, or take the message and drop the connection before answering.
 */
function threadedHermes(answer: (message: string) => string) {
  const threads = new Map<string, Row[]>();
  const behaviors: ChatBehavior[] = [];
  let posts = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).split("?")[0];
    const [, , rest] = path.match(/\/p\/([^/]+)(\/.*)$/) ?? [];
    const method = init?.method ?? "GET";
    if (method === "POST" && rest === "/api/sessions") return json({ id: JSON.parse(String(init!.body)).id }, 201);
    const messages = rest?.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (method === "GET" && messages) {
      const limit = Number(new URL(String(url)).searchParams.get("limit") ?? 50);
      return json({ data: (threads.get(messages[1]) ?? []).slice(-limit) });
    }
    const chat = rest?.match(/^\/api\/sessions\/([^/]+)\/chat$/);
    if (method === "POST" && chat) {
      posts++;
      const behavior = behaviors.shift() ?? "ok";
      if (behavior === "down") throw new TypeError("fetch failed");
      const { message } = JSON.parse(String(init!.body));
      const rows = threads.get(chat[1]) ?? [];
      threads.set(chat[1], rows);
      rows.push({ role: "user", content: message, timestamp: Date.now() / 1000 });
      rows.push({ role: "assistant", content: "", tool_calls: [{ function: { name: "terminal" } }], timestamp: Date.now() / 1000 });
      rows.push({ role: "assistant", content: answer(message), timestamp: Date.now() / 1000 });
      if (behavior === "drop-after-receiving") return json({ error: "upstream closed" }, 502);
      return json({ status: "completed", message: { role: "assistant", content: answer(message) }, usage: { input_tokens: 10, output_tokens: 5 } });
    }
    if (rest === "/models") return json({ data: [] });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { fetch, threads, behaviors, posts: () => posts };
}

async function setup(answer: (message: string) => string = () => "listo") {
  const hermes = threadedHermes(answer);
  t = await createTestApp({ fetch: hermes.fetch as never });
  await t.api.post("/api/agents", dsaSpec({ name: "finanzas", domains: ["gasto"] }));
  await t.api.post("/api/agents", dsaSpec({ name: "vuelos", domains: ["vuelo"] }));
  return { hermes, prisma: t.get<PrismaService>(PrismaService), threads: t.get<ThreadsService>(ThreadsService) };
}

describe("Durable turns", () => {
  it("rides out a gateway restart instead of failing the task", async () => {
    const { hermes } = await setup();
    hermes.behaviors.push("down", "down");

    const res = await t.api.post("/api/matrix/dispatch", { agent: "finanzas", task: "resume mis gastos" });

    expect(res.body).toMatchObject({ status: "ok", content: "listo" });
    expect(hermes.threads.get("mack-finanzas")!.filter((r) => r.role === "user")).toHaveLength(1);
  });

  it("collects the reply from the thread when the connection drops after Hermes took the turn, without sending it twice", async () => {
    const { hermes, prisma } = await setup(() => "pagado: no, solo lo revisé");
    hermes.behaviors.push("drop-after-receiving");

    const res = await t.api.post("/api/matrix/dispatch", { agent: "finanzas", task: "revisa la tarjeta" });

    expect(res.body).toMatchObject({ status: "ok", content: "pagado: no, solo lo revisé" });
    expect(hermes.posts()).toBe(1);
    expect(await prisma.turn.findFirst()).toMatchObject({ status: "done", failed: false, attempts: 1 });
  });

  it("after a restart, posts a group reply Hermes already wrote and lets the mentioned bot carry on", async () => {
    const { hermes, prisma, threads } = await setup((m) => (m.includes("@finanzas") ? "Ya busqué: hay vuelo a $3,200. @finanzas ¿cabe?" : "Sí cabe en el presupuesto."));
    const group = (await t.api.post("/api/groups", { name: "Viaje", members: ["vuelos", "finanzas"] })).body;
    // The state a crash leaves: the turn was sent and answered in Hermes, but Mack never posted it to the group.
    const turn = await prisma.turn.create({
      data: { id: "turn-aaaaaaaaaaaa", agent: "vuelos", kind: "group", origin: { kind: "group", id: group.id, label: "Grupo «Viaje»" }, body: "x", source: "group", context: { groupId: group.id, depth: 0 }, status: "running", attempts: 1 },
    });
    hermes.threads.set("mack-vuelos", [
      { role: "user", content: `<<origen {"kind":"group","id":"${group.id}","label":"Grupo «Viaje»","turn":"${turn.id}"}>>\n@finanzas`, timestamp: 1 },
      { role: "assistant", content: "Ya busqué: hay vuelo a $3,200. @finanzas ¿cabe?", timestamp: 2 },
    ]);
    await prisma.agent.update({ where: { name: "vuelos" }, data: { threadId: "mack-vuelos" } });

    await threads.resume();
    await expect.poll(async () => (await prisma.groupMessage.findMany({ where: { groupId: group.id } })).map((m) => m.author), { timeout: 2000 }).toEqual(["vuelos", "finanzas"]);

    expect(hermes.threads.get("mack-vuelos")!.filter((r) => r.role === "user")).toHaveLength(1);
    expect((await prisma.turn.findUnique({ where: { id: turn.id } }))!.status).toBe("done");
  });

  it("after a restart, wakes a bot once for trigger events it never got to", async () => {
    const { hermes, prisma, threads } = await setup(() => "[SILENT]");
    const trigger = (await t.api.post("/api/bots/finanzas/triggers", { name: "Cargos", instructions: "Avísame de cargos raros" })).body;
    await prisma.turn.create({
      data: { id: "turn-bbbbbbbbbbbb", agent: "finanzas", kind: "trigger", origin: { kind: "trigger", id: trigger.id, label: "⚡ Cargos" }, body: "<<eventos>>", source: "trigger", context: { triggerId: trigger.id } },
    });
    await prisma.triggerEvent.create({ data: { triggerId: trigger.id, dedupeKey: "d1", payload: "{}", status: "firing", turnId: "turn-bbbbbbbbbbbb" } });

    await threads.resume();

    expect(hermes.posts()).toBe(1);
    expect(await prisma.triggerRun.findMany()).toMatchObject([{ triggerId: trigger.id, events: 1, silent: true, failed: false }]);
    expect((await prisma.triggerEvent.findFirst())!.status).toBe("fired");
  });

  it("does not rerun Mack's own task after a restart, since Mack already saw it fail", async () => {
    const { hermes, prisma, threads } = await setup();
    await prisma.turn.create({
      data: { id: "turn-cccccccccccc", agent: "finanzas", kind: "matrix", origin: { kind: "matrix", label: "Tarea de Mack" }, body: "x", source: "matrix" },
    });

    await threads.resume();

    expect(hermes.posts()).toBe(0);
    expect(await prisma.turn.findUnique({ where: { id: "turn-cccccccccccc" } })).toMatchObject({ status: "done", failed: true });
  });

  it("gives up with the real cause when the gateway stays down", async () => {
    const { hermes } = await setup();
    hermes.behaviors.push("down", "down", "down");

    const res = await t.api.post("/api/matrix/dispatch", { agent: "finanzas", task: "x" });

    expect(res.body.status).toBe("error");
    expect(res.body.content).toMatch(/no volvió a tiempo/);
  });
});
