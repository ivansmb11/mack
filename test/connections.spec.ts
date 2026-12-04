import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { ConnectionsService } from "../src/connections/connections.service.js";
import { GatewayReloader } from "../src/hermes/gateway-reloader.js";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Hermes' dashboard MCP API, as far as Mack uses it. */
function fakeDashboard() {
  const calls: { method: string; url: string; token: string | undefined; body: unknown }[] = [];
  const servers: Record<string, { name: string; url: string; auth: string; enabled: boolean }> = {};
  let flowStatus = "authorization_required";
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const token = (init?.headers as Record<string, string> | undefined)?.["x-hermes-session-token"];
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url: String(url), token, body });
    if (u.port !== "9119") throw new Error(`unexpected ${method} ${url}`);
    if (method === "GET" && u.pathname === "/api/mcp/servers") return json({ servers: Object.values(servers) });
    if (method === "POST" && u.pathname === "/api/mcp/servers") return (servers[body.name] = { ...body, enabled: true }), json(servers[body.name]);
    if (method === "DELETE" && u.pathname.startsWith("/api/mcp/servers/")) return delete servers[u.pathname.split("/")[4]], json({ ok: true });
    if (method === "POST" && u.pathname.endsWith("/auth"))
      return json({ flow_id: "flow-1", status: "authorization_required", authorization_url: "https://linear.app/oauth/authorize?state=s1" });
    if (method === "GET" && u.pathname === "/api/mcp/oauth/flows/flow-1")
      return json({ flow_id: "flow-1", status: flowStatus, tools: flowStatus === "approved" ? [{ name: "list_issues", description: "x" }] : null });
    if (method === "GET" && u.pathname.startsWith("/api/mcp/oauth/callback/")) return (flowStatus = "approved"), new Response("<h1>ok</h1>");
    if (method === "GET" && u.pathname === "/api/mcp/catalog")
      return json({ entries: [{ name: "linear", description: "Issues", url: "https://mcp.linear.app/mcp", transport: "http", auth_type: "oauth" }, { name: "local", description: "x", url: null, transport: "stdio", auth_type: null }] });
    throw new Error(`unexpected ${method} ${url}`);
  };
  return { calls, servers, fetch };
}

async function setup() {
  const dash = fakeDashboard();
  t = await createTestApp({ fetch: dash.fetch });
  writeFileSync(join(t.root, "hermes-dashboard.token"), "dash-token\n");
  await t.api.post("/api/agents", dsaSpec({ name: "dev", domains: ["bug"] }));
  const connections = t.get<ConnectionsService>(ConnectionsService);
  connections.settleIntervalMs = 1;
  return { dash, connections };
}

describe("Connections", () => {
  it("adds an OAuth server to one bot, with the provider sending the browser back to Mack", async () => {
    const { dash } = await setup();

    const res = await t.api.post("/api/bots/dev/connections", { name: "linear", url: "https://mcp.linear.app/mcp" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "linear", auth: "oauth", connected: false });
    expect(dash.calls[0]).toMatchObject({ method: "POST", token: "dash-token", body: { name: "linear", url: "https://mcp.linear.app/mcp", auth: "oauth" } });
    expect(dash.calls[0].url).toContain("profile=dev");
    const config = parse(readFileSync(join(t.hermes.profileDir("dev"), "config.yaml"), "utf8"));
    expect(config.mcp_servers.linear.oauth.redirect_uri).toBe("https://mack.test/oauth/mcp/callback/linear");
  });

  it("relays only the OAuth parameters from the public callback, then reloads the bots once approved", async () => {
    const { dash, connections } = await setup();
    await t.api.post("/api/bots/dev/connections", { name: "linear", url: "https://mcp.linear.app/mcp" });
    const flow = (await t.api.post("/api/bots/dev/connections/linear/connect")).body;
    expect(flow).toMatchObject({ flowId: "flow-1", status: "authorization_required", authorizationUrl: expect.stringContaining("linear.app") });

    const page = await t.http.get("/oauth/mcp/callback/linear?code=c1&state=s1&evil=1");

    expect(page.status).toBe(200);
    expect(page.text).toContain("Conectado");
    expect(page.text).toContain("/#/bot/dev");
    const relayed = dash.calls.find((c) => c.url.includes("/oauth/callback/"))!;
    expect(new URL(relayed.url).search).toBe("?code=c1&state=s1");
    await t.app.get(GatewayReloader).flush();
    expect(t.hermes.gatewayRestarts).toBe(1);

    expect((await t.api.get("/api/bots/dev/connections/flows/flow-1")).body).toMatchObject({ status: "approved", tools: [{ name: "list_issues" }] });
    expect((await t.api.get("/api/bots/dev/connections/flows/nope")).status).toBe(404);
  });

  it("refuses callbacks for names Hermes could never have issued", async () => {
    const { dash } = await setup();
    const page = await t.http.get("/oauth/mcp/callback/..%2F..%2Fapi?code=x&state=y");
    expect(page.text).toContain("No se pudo conectar");
    expect(dash.calls.some((c) => c.url.includes("/oauth/callback/"))).toBe(false);
  });

  it("reports a bot connected once it holds a token, and removing it deletes the token", async () => {
    const { connections } = await setup();
    await t.api.post("/api/bots/dev/connections", { name: "linear", url: "https://mcp.linear.app/mcp" });
    const tokens = join(t.hermes.profileDir("dev"), "mcp-tokens");
    mkdirSync(tokens, { recursive: true });
    writeFileSync(join(tokens, "linear.json"), "{}");
    writeFileSync(join(tokens, "linear.client.json"), "{}");

    expect((await t.api.get("/api/bots/dev/connections")).body).toMatchObject([{ name: "linear", connected: true }]);
    expect((await t.api.delete("/api/bots/dev/connections/linear")).status).toBe(204);
    expect(existsSync(join(tokens, "linear.json"))).toBe(false);
    expect(existsSync(join(tokens, "linear.client.json"))).toBe(false);
    await t.app.get(GatewayReloader).flush();
    expect(t.hermes.gatewayRestarts).toBe(1);
  });

  it("offers only remote servers from Hermes' catalog and rejects plain-http URLs", async () => {
    await setup();
    expect((await t.api.get("/api/connections/catalog")).body).toEqual([{ name: "linear", description: "Issues", url: "https://mcp.linear.app/mcp", auth: "oauth" }]);
    expect((await t.api.post("/api/bots/dev/connections", { name: "x", url: "http://evil.example/mcp" })).status).toBe(400);
  });
});
