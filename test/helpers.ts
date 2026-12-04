import "reflect-metadata";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import Database from "better-sqlite3";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { MACK_TOKEN } from "../src/auth/token.guard.js";
import { type MackConfig, MACK_CONFIG, PROJECT_ROOT } from "../src/config/config.js";
import { AGENT_RUNNER, type AgentRunner, SANDBOX_JANITOR } from "../src/factory/agent-runner.js";
import { fakeHermes, HERMES } from "../src/hermes/hermes.js";
import { FETCH, type Fetch } from "../src/matrix/fetch.js";
import { configureApp } from "../src/main.js";
import { ThreadsService } from "../src/threads/threads.service.js";
import { SANDBOXES } from "../src/dsa/sandboxes.js";
import { DISPLAY, type Display, type LeaseHolder } from "../src/screen/hermes-display.js";
import type { RfbConnector, ScreenGrabber } from "../src/screen/rfb-relay.js";
import { RFB_CONNECTOR, SCREEN_GRABBER } from "../src/screen/screen.service.js";
import { loadPacks } from "../src/packs/packs.js";
import { PacksService } from "../src/packs/packs.service.js";

export const TOKEN = "t".repeat(64);

function migratedDatabase(dir: string): string {
  const file = join(dir, "mack.db");
  const db = new Database(file);
  const migrations = join(PROJECT_ROOT, "prisma/migrations");
  for (const m of readdirSync(migrations).filter((d) => !d.endsWith(".toml")).sort())
    db.exec(readFileSync(join(migrations, m, "migration.sql"), "utf8"));
  db.close();
  return `file:${file}`;
}

export interface TestAppOptions {
  pricing?: MackConfig["pricing"];
  fetch?: Fetch;
  runner?: AgentRunner;
  janitor?: () => Promise<number>;
  maxConcurrent?: number;
  rfbConnector?: RfbConnector;
  screenGrabber?: ScreenGrabber;
}

export async function createTestApp(opts: TestAppOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "mack-test-"));
  const repos = join(root, "repos");
  mkdirSync(repos);
  process.env.DATABASE_URL = migratedDatabase(root);

  const config: MackConfig = {
    domain: "mack.test",
    server: { host: "127.0.0.1", port: 7777 },
    hermes: {
      bin: "hermes",
      home: join(root, "hermes"),
      orchestrator: "mack",
      apiUrl: "http://127.0.0.1:8642",
      dashboardUrl: "http://127.0.0.1:9119",
      inheritEnv: ["ANTHROPIC_API_KEY"],
    },
    dataDir: root,
    factory: {
      imageName: "sandcastle:test",
      defaultModel: "claude-test",
      maxConcurrent: opts.maxConcurrent ?? 2,
      skillPacks: ["demo"],
      repoRoots: [repos],
    },
    guardrails: { reviewModel: "cheap-model", helperModel: "helper-model", approvalMinutes: 15, sandbox: { image: "sandbox:test", cpus: 1, memoryMb: 1024, runtime: "runsc-test", docker: "docker-test" } },
    pricing: opts.pricing ?? {},
  };
  const hermes = fakeHermes(config.hermes.home);
  const vendored: string[] = [];
  const packs = {
    packs: new Map([
      ...loadPacks(join(PROJECT_ROOT, "packs")),
      ["demo", { name: "demo", description: "demo", repo: "x", commit: "abcdef1", skills: ["skills/a"] }],
    ]),
    resolve(names: string[]) {
      return names.map((n) => {
        const pack = this.packs.get(n);
        if (!pack) throw new BadRequestException(`Unknown skill pack "${n}"`);
        return pack;
      });
    },
    async vendor(pack: { name: string }) {
      vendored.push(pack.name);
      return join(root, "packs", pack.name);
    },
  };

  const sandboxes = { removed: [] as string[], pruned: 0, remove: async (dir: string) => (sandboxes.removed.push(dir), 1), prune: async () => (sandboxes.pruned++, 0) };
  const display = fakeDisplay();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MACK_CONFIG).useValue(config)
    .overrideProvider(MACK_TOKEN).useValue(TOKEN)
    .overrideProvider(HERMES).useValue(hermes)
    .overrideProvider(PacksService).useValue(packs)
    .overrideProvider(FETCH).useValue(opts.fetch ?? (async () => new Response("{}")))
    .overrideProvider(SANDBOXES).useValue(sandboxes)
    .overrideProvider(AGENT_RUNNER).useValue(opts.runner ?? (async () => ({ commits: [], completed: true, output: "" })))
    .overrideProvider(SANDBOX_JANITOR).useValue(opts.janitor ?? (async () => 0))
    .overrideProvider(DISPLAY).useValue(display)
    .overrideProvider(RFB_CONNECTOR).useValue(opts.rfbConnector ?? (() => null))
    .overrideProvider(SCREEN_GRABBER).useValue(opts.screenGrabber ?? (async () => null))
    .compile();

  const app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true })) as NestExpressApplication;
  const threads = moduleRef.get(ThreadsService);
  Object.assign(threads, { retryDelaysMs: [5, 5], pollMs: 5, resumeWaitMs: 100 });
  await app.init();
  const http = request(app.getHttpServer());
  const auth = { authorization: `Bearer ${TOKEN}` };

  return {
    app,
    moduleRef,
    root,
    repos,
    config,
    hermes,
    sandboxes,
    display,
    vendored,
    get: <T>(token: unknown) => moduleRef.get(token as never) as T,
    api: {
      get: (path: string) => http.get(path).set(auth),
      post: (path: string, body?: object | string, type = "application/json") =>
        http.post(path).set(auth).set("content-type", type).send(body ?? {}),
      put: (path: string, body: object) => http.put(path).set(auth).send(body),
      patch: (path: string, body: object) => http.patch(path).set(auth).send(body),
      delete: (path: string) => http.delete(path).set(auth),
    },
    http,
  };
}

export const dsaSpec = (overrides: Record<string, unknown> = {}) => ({
  name: "finanzas",
  description: "Finanzas personales en México",
  domains: ["gastos", "factura", "sat", "estado de cuenta"],
  model: { provider: "anthropic", default: "claude-sonnet-5-5" },
  packs: ["demo"],
  soul: "# Finanzas\nEres el DSA de finanzas.",
  ...overrides,
});

export const chatReply = (content: string, usage = { prompt_tokens: 100, completion_tokens: 50 }) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), {
    headers: { "content-type": "application/json" },
  });

/** What Hermes streams for one finished session turn. */
export const streamedTurn = (content: string, usage: Record<string, number>, runId = "run_test") =>
  new Response(
    [
      ["run.started", { run_id: runId }],
      ["assistant.completed", { run_id: runId, content }],
      ["run.completed", { run_id: runId, usage }],
      ["done", {}],
    ]
      .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

export interface SessionTurn {
  agent: string;
  session: string;
  message: string;
  author: string;
}

/**
 * A Hermes host gateway that only speaks the session API: bots answer every turn in their one thread.
 * `reply` may throw to simulate a gateway that can't be reached for that bot.
 */
/** Hermes' screen per bot, in memory: started screens and who holds each one. */
export function fakeDisplay() {
  const running = new Set<string>();
  const holders = new Map<string, LeaseHolder>();
  const status = async (bot: string) => ({ running: running.has(bot), blocker: null, holder: holders.get(bot) ?? "agent", geometry: "1440x900" });
  const display: Display & { running: Set<string>; holders: Map<string, LeaseHolder> } = {
    running,
    holders,
    status,
    takeOver: async (bot) => (holders.set(bot, "human"), status(bot)),
    handBack: async (bot) => (holders.set(bot, "agent"), status(bot)),
  };
  return display;
}

export function sessionHermes(reply: (turn: SessionTurn) => string, usage = { input_tokens: 100, output_tokens: 50 }) {
  const turns: SessionTurn[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).split("?")[0];
    const [, agent, rest] = path.match(/\/p\/([^/]+)(\/.*)$/) ?? [];
    const method = init?.method ?? "GET";
    if (method === "POST" && rest === "/api/sessions") return json({ id: JSON.parse(String(init!.body)).id }, 201);
    if (method === "GET" && /^\/api\/sessions\/[^/]+\/messages$/.test(rest ?? "")) return json({ data: [] });
    const chat = rest?.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (method === "POST" && chat) {
      const body = JSON.parse(String(init!.body));
      const turn = { agent, session: chat[1], message: body.message, author: body.author?.name };
      turns.push(turn);
      return streamedTurn(reply(turn), usage);
    }
    if (rest === "/models") return json({ data: [] });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { turns, fetch };
}
