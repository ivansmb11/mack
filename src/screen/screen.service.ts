import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { BadRequestException, Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { type WebSocket, WebSocketServer } from "ws";
import { DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import { DISPLAY, type Display, type ScreenStatus } from "./hermes-display.js";
import { RfbClientFilter } from "./rfb-filter.js";
import { leaseWatcher, type RfbConnector, type ScreenGrabber } from "./rfb-relay.js";

export const RFB_CONNECTOR = Symbol("RFB_CONNECTOR");
export const SCREEN_GRABBER = Symbol("SCREEN_GRABBER");

const TICKET_TTL_MS = 30_000;
const SCREEN_PATH = /^\/api\/bots\/([^/]+)\/screen\/ws$/;
const CLOSE_SCREEN_OFF = 4001;
const CLOSE_BAD_TICKET = 4401;
const CLOSE_PROTOCOL = 1003;
/** A slow viewer must not make Mack buffer the whole framebuffer stream in memory. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const DRAIN_CHECK_MS = 50;

/** The bot a screen-stream URL points at, or null for any other path or an undecodable name. */
function screenBot(url: string | undefined): string | null {
  const match = SCREEN_PATH.exec(new URL(url ?? "/", "http://mack").pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/**
 * Each bot's screen in Mack's dashboard: status, start, takeover and the live VNC stream. Browsers can't put the
 * bearer token on a WebSocket, so the stream opens with a single-use ticket minted over the authenticated API.
 */
@Injectable()
export class ScreenService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ScreenService.name);
  private readonly tickets = new Map<string, { bot: string; expires: number }>();
  private readonly wss = new WebSocketServer({ noServer: true });

  constructor(
    private readonly dsas: DsaService,
    @Inject(HERMES) private readonly hermes: Hermes,
    @Inject(DISPLAY) private readonly display: Display,
    @Inject(RFB_CONNECTOR) private readonly connect: RfbConnector,
    @Inject(SCREEN_GRABBER) private readonly grab: ScreenGrabber,
    private readonly adapterHost: HttpAdapterHost,
  ) {}

  onApplicationBootstrap() {
    this.adapterHost.httpAdapter.getHttpServer().on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const bot = screenBot(req.url);
      if (!bot) return socket.destroy();
      this.wss.handleUpgrade(req, socket, head, (ws) => this.stream(bot, req, ws));
    });
  }

  onModuleDestroy() {
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
  }

  async status(bot: string): Promise<ScreenStatus> {
    await this.requireSandboxed(bot);
    return this.display.status(bot);
  }

  async takeOver(bot: string) {
    await this.requireSandboxed(bot);
    return this.display.takeOver(bot);
  }

  async handBack(bot: string) {
    await this.requireSandboxed(bot);
    return this.display.handBack(bot);
  }

  /** Null while the screen is off, and while Iván holds it: the frame may show what he is typing. */
  async thumbnail(bot: string): Promise<Buffer | null> {
    await this.requireSandboxed(bot);
    if ((await this.display.status(bot)).holder === "human") return null;
    return this.grab(this.hermes.profileDir(bot));
  }

  async ticket(bot: string): Promise<{ ticket: string; expiresInMs: number }> {
    await this.requireSandboxed(bot);
    const now = Date.now();
    for (const [t, v] of this.tickets) if (v.expires < now) this.tickets.delete(t);
    const ticket = randomBytes(24).toString("base64url");
    this.tickets.set(ticket, { bot, expires: now + TICKET_TTL_MS });
    return { ticket, expiresInMs: TICKET_TTL_MS };
  }

  private async requireSandboxed(bot: string) {
    const agent = await this.dsas.require(bot);
    if (agent.computer !== "sandbox") throw new BadRequestException(`${bot} trabaja en tu Mac; la pantalla solo existe en su propia computadora`);
  }

  private redeem(bot: string, ticket: string | null): boolean {
    const entry = ticket ? this.tickets.get(ticket) : undefined;
    if (!entry) return false;
    this.tickets.delete(ticket!);
    return entry.bot === bot && entry.expires >= Date.now();
  }

  private stream(bot: string, req: IncomingMessage, ws: WebSocket) {
    if (!this.redeem(bot, new URL(req.url ?? "/", "http://mack").searchParams.get("ticket"))) {
      ws.close(CLOSE_BAD_TICKET, "ticket vencido o usado");
      return;
    }
    const profileDir = this.hermes.profileDir(bot);
    const relay = this.connect(profileDir);
    if (!relay?.stdin || !relay.stdout) {
      ws.close(CLOSE_SCREEN_OFF, "la pantalla está apagada");
      return;
    }
    const filter = new RfbClientFilter(leaseWatcher(profileDir));

    const screenOff = () => ws.readyState === ws.OPEN && ws.close(CLOSE_SCREEN_OFF, "la pantalla se apagó");
    relay.stdout.on("data", (chunk: Buffer) => {
      ws.send(chunk);
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) relay.stdout!.pause();
    });
    const drain = setInterval(() => relay.stdout!.isPaused() && ws.bufferedAmount < MAX_BUFFERED_BYTES && relay.stdout!.resume(), DRAIN_CHECK_MS);
    relay.on("exit", screenOff);
    relay.on("error", (err) => {
      this.logger.warn(`Pantalla de ${bot}: no pude abrir el relay (${err.message})`);
      screenOff();
    });
    relay.stdin.on("error", () => ws.terminate());
    ws.on("error", () => relay.kill());
    ws.on("message", (data, isBinary) => {
      if (!isBinary) return ws.close(CLOSE_PROTOCOL, "RFB es binario");
      try {
        const allowed = filter.feed(Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]));
        if (allowed.length) relay.stdin!.write(allowed);
      } catch (err) {
        this.logger.warn(`Pantalla de ${bot}: ${(err as Error).message}`);
        ws.close(CLOSE_PROTOCOL, (err as Error).message.slice(0, 100));
      }
    });
    ws.on("close", () => {
      clearInterval(drain);
      relay.kill();
    });
  }
}
