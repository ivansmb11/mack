import { afterEach, describe, expect, it } from "vitest";
import { PendingApprovals, toPendingApproval } from "../src/threads/pending-approvals.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

const frame = (event: string, data: unknown) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A bot whose background turn asks for an approval and then waits until the test lets it finish. */
function askingHermes() {
  let finish!: () => void;
  const released = new Promise<void>((r) => (finish = r));
  let asked!: () => void;
  const askedYet = new Promise<void>((r) => (asked = r));
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST" && path.endsWith("/api/sessions")) return json({ id: JSON.parse(String(init.body)).id }, 201);
    if (path.endsWith("/messages")) return json({ data: [] });
    if (path.endsWith("/chat/stream")) {
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(frame("run.started", { run_id: "run_bg" }));
          controller.enqueue(
            frame("approval.request", { run_id: "run_bg", request_id: "req_1", command: "rm -rf /workspace/viejo", choices: ["once", "deny"], timeout_s: 600 }),
          );
          asked();
          await released;
          controller.enqueue(frame("assistant.completed", { run_id: "run_bg", content: "listo" }));
          controller.enqueue(frame("run.completed", { run_id: "run_bg", usage: { input_tokens: 1, output_tokens: 1 } }));
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${path}`);
  };
  return { fetch, finish, askedYet };
}

describe("Approvals from turns nobody is watching", () => {
  it("lists what a background turn asks for, with its deadline, until the turn is over", async () => {
    const hermes = askingHermes();
    t = await createTestApp({ fetch: hermes.fetch });
    await t.api.post("/api/agents", dsaSpec());

    const task = t.api.post("/api/matrix/dispatch", { agent: "finanzas", task: "limpia tu carpeta" }).then((r) => r);
    await hermes.askedYet;
    await new Promise((r) => setTimeout(r, 20));

    const pending = (await t.api.get("/api/bots/finanzas/approvals")).body;
    expect(pending).toEqual([
      expect.objectContaining({ agent: "finanzas", runId: "run_bg", requestId: "req_1", command: "rm -rf /workspace/viejo", during: expect.any(String) }),
    ]);
    const waitMs = Date.parse(pending[0].expiresAt) - Date.parse(pending[0].requestedAt);
    expect(waitMs).toBe(600_000);

    hermes.finish();
    expect((await task).body).toMatchObject({ status: "ok", content: "listo" });
    expect((await t.api.get("/api/bots/finanzas/approvals")).body).toEqual([]);
  });

  it("forgets an approval once Hermes has given up on it", () => {
    const approvals = new PendingApprovals();
    const asked = new Date("2026-12-04T10:00:00Z");
    approvals.add(toPendingApproval("finanzas", "Trigger: deploys", { run_id: "r1" }, 900, asked)!);

    expect(approvals.list("finanzas", asked.getTime() + 899_000)).toHaveLength(1);
    expect(approvals.list("finanzas", asked.getTime() + 900_000)).toEqual([]);
  });
});
