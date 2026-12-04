import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException, HttpException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy } from "@nestjs/common";
import { MACK_CONFIG, type MackConfig } from "../config/config.js";
import { DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes, patchConfigYaml } from "../hermes/hermes.js";
import { FETCH, type Fetch } from "../matrix/fetch.js";

/** Several connections approved in a row cost one gateway restart, not one each. */
export const RELOAD_DEBOUNCE_MS = 5_000;
const CALLBACK_SETTLE_TRIES = 15;
const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;
/** Files Hermes keeps per OAuth server in <profile>/mcp-tokens/. */
const TOKEN_FILES = (name: string) => [`${name}.json`, `${name}.client.json`, `${name}.meta.json`, `${name}.cimd-off`];

export type ConnectionAuth = "oauth" | "none";

export interface Connection {
  name: string;
  url: string | null;
  auth: string;
  enabled: boolean;
  /** OAuth servers count as connected once Hermes holds a token for this bot. */
  connected: boolean;
}

export interface CatalogEntry {
  name: string;
  description: string;
  url: string;
  auth: string;
  installed?: boolean;
}

export interface FlowStatus {
  flowId: string;
  status: string;
  authorizationUrl?: string;
  tools?: { name: string; description?: string }[];
  error?: string;
}

interface HermesFlow {
  flow_id: string;
  status: string;
  authorization_url?: string;
  error?: string | null;
  tools?: { name: string; description?: string }[] | null;
}

/**
 * MCP connections per bot, with OAuth done by Hermes (PKCE, dynamic client registration, token refresh,
 * tokens at 0600 in the bot's own profile and out of the model's reach). Mack drives Hermes' loopback
 * dashboard API, points the provider's redirect at itself so consent works from any device on the tailnet,
 * and restarts the gateway afterwards because bots only discover MCP servers at startup.
 */
@Injectable()
export class ConnectionsService implements OnModuleDestroy {
  private readonly logger = new Logger(ConnectionsService.name);
  /** Flows Mack started, so an approval can trigger the reload and the callback page can link back to the bot. */
  private readonly flows = new Map<string, { bot: string; server: string; reloaded: boolean }>();
  private reloadTimer: NodeJS.Timeout | null = null;
  reloadDebounceMs = RELOAD_DEBOUNCE_MS;
  settleIntervalMs = 1_000;

  constructor(
    private readonly dsas: DsaService,
    @Inject(HERMES) private readonly hermes: Hermes,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
    @Inject(FETCH) private readonly fetch: Fetch,
  ) {}

  onModuleDestroy() {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
  }

  async list(bot: string): Promise<Connection[]> {
    await this.dsas.require(bot);
    const { servers } = await this.dashboard<{ servers: { name: string; url: string | null; auth: string | null; enabled: boolean }[] }>(
      "GET",
      `/api/mcp/servers?profile=${encodeURIComponent(bot)}`,
    );
    return servers.map((s) => ({
      name: s.name,
      url: s.url,
      auth: s.auth ?? "none",
      enabled: s.enabled,
      connected: s.auth !== "oauth" || this.hasToken(bot, s.name),
    }));
  }

  /** Hermes' curated remote MCP servers; stdio entries are left out since they install code on this Mac. */
  async catalog(): Promise<CatalogEntry[]> {
    const { entries } = await this.dashboard<{ entries: { name: string; description: string; url: string | null; transport: string; auth_type: string | null }[] }>(
      "GET",
      "/api/mcp/catalog",
    );
    return entries
      .filter((e) => e.transport === "http" && e.url)
      .map((e) => ({ name: e.name, description: e.description, url: e.url!, auth: e.auth_type ?? "none" }));
  }

  async add(bot: string, input: { name: string; url: string; auth: ConnectionAuth }): Promise<Connection> {
    await this.dsas.require(bot);
    if (!SERVER_NAME.test(input.name)) throw new BadRequestException("Nombre inválido: minúsculas, números, - y _");
    await this.dashboard("POST", `/api/mcp/servers?profile=${encodeURIComponent(bot)}`, { name: input.name, url: input.url, auth: input.auth });
    if (input.auth === "oauth")
      patchConfigYaml(join(this.hermes.profileDir(bot), "config.yaml"), {
        mcp_servers: { [input.name]: { oauth: { redirect_uri: this.callbackUrl(input.name) } } },
      });
    else this.scheduleReload();
    const added = (await this.list(bot)).find((c) => c.name === input.name);
    if (!added) throw new NotFoundException(`Hermes no guardó "${input.name}"`);
    return added;
  }

  /** Starts consent; Iván opens the returned URL in his browser. */
  async connect(bot: string, server: string): Promise<FlowStatus> {
    await this.dsas.require(bot);
    const flow = await this.dashboard<HermesFlow>("POST", `/api/mcp/servers/${encodeURIComponent(server)}/auth?profile=${encodeURIComponent(bot)}`);
    this.flows.set(flow.flow_id, { bot, server, reloaded: false });
    return this.toStatus(flow);
  }

  async flow(bot: string, flowId: string): Promise<FlowStatus> {
    const tracked = this.flows.get(flowId);
    if (!tracked || tracked.bot !== bot) throw new NotFoundException("Flujo no encontrado o expirado");
    const flow = await this.dashboard<HermesFlow>("GET", `/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`);
    if (flow.status === "approved" && !tracked.reloaded) {
      tracked.reloaded = true;
      this.scheduleReload();
    }
    return this.toStatus(flow);
  }

  /**
   * The provider's redirect lands here, in Iván's browser and without Mack's token. Hermes matches it to its flow
   * by the OAuth state (constant-time) and rejects anything else; Mack only relays the standard parameters.
   */
  async callback(server: string, query: Record<string, string | undefined>): Promise<{ ok: boolean; bot: string | null }> {
    if (!SERVER_NAME.test(server)) return { ok: false, bot: null };
    const params = new URLSearchParams(
      Object.entries(query).filter((e): e is [string, string] => ["code", "state", "error", "iss"].includes(e[0]) && typeof e[1] === "string"),
    );
    const res = await this.fetch(`${this.config.hermes.dashboardUrl}/api/mcp/oauth/callback/${server}?${params}`);
    const pending = [...this.flows.entries()].filter(([, f]) => f.server === server && !f.reloaded);
    // Hermes exchanges the code on a worker thread; wait briefly so the reload doesn't depend on the dashboard tab polling.
    for (let i = 0; i < CALLBACK_SETTLE_TRIES && pending.some(([, f]) => !f.reloaded); i++) {
      for (const [flowId, f] of pending) await this.flow(f.bot, flowId).catch(() => undefined);
      if (pending.some(([, f]) => !f.reloaded)) await new Promise((r) => setTimeout(r, this.settleIntervalMs));
    }
    return { ok: res.ok, bot: pending[0]?.[1].bot ?? null };
  }

  async remove(bot: string, server: string): Promise<void> {
    await this.dsas.require(bot);
    if (!SERVER_NAME.test(server)) throw new BadRequestException("Nombre inválido");
    await this.dashboard("DELETE", `/api/mcp/servers/${encodeURIComponent(server)}?profile=${encodeURIComponent(bot)}`);
    const tokens = join(this.hermes.profileDir(bot), "mcp-tokens");
    for (const file of TOKEN_FILES(server)) rmSync(join(tokens, file), { force: true });
    this.scheduleReload();
  }

  private scheduleReload() {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.hermes.restartGateway().catch((err: Error) => this.logger.error(`No pude reiniciar el gateway: ${err.message}`));
    }, this.reloadDebounceMs);
    this.reloadTimer.unref();
  }

  /** Waits out a pending reload; for tests and for callers that must know the bots are reloading. */
  async flushReload(): Promise<void> {
    if (!this.reloadTimer) return;
    clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    await this.hermes.restartGateway();
  }

  private hasToken(bot: string, server: string): boolean {
    return existsSync(join(this.hermes.profileDir(bot), "mcp-tokens", `${server}.json`));
  }

  private callbackUrl(server: string): string {
    const base = (this.config.appUrl ?? `https://${this.config.domain}`).replace(/\/$/, "");
    return `${base}/oauth/mcp/callback/${server}`;
  }

  private toStatus(flow: HermesFlow): FlowStatus {
    return {
      flowId: flow.flow_id,
      status: flow.status,
      ...(flow.authorization_url && { authorizationUrl: flow.authorization_url }),
      ...(flow.tools && { tools: flow.tools.map(({ name, description }) => ({ name, description })) }),
      ...(flow.error && { error: flow.error }),
    };
  }

  private async dashboard<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(`${this.config.hermes.dashboardUrl}${path}`, {
        method,
        headers: { "x-hermes-session-token": this.token(), ...(body !== undefined && { "content-type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch (err) {
      throw new HttpException(`El dashboard de Hermes no responde (${(err as Error).message}). ¿Está corriendo el servicio?`, 503);
    }
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as T & { detail?: string }) : (null as T);
    if (!res.ok) throw new HttpException((parsed as { detail?: string } | null)?.detail ?? `Hermes respondió ${res.status}`, res.status >= 500 ? 502 : res.status);
    return parsed;
  }

  private token(): string {
    const path = join(this.config.dataDir, "hermes-dashboard.token");
    if (!existsSync(path)) throw new HttpException(`Falta ${path}; corre scripts/bootstrap.sh`, 503);
    return readFileSync(path, "utf8").trim();
  }
}
