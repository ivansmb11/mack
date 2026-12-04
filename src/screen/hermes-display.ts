import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpException } from "@nestjs/common";

export type LeaseHolder = "agent" | "human";

export interface ScreenStatus {
  running: boolean;
  /** Why Hermes would refuse to start the screen now (missing packages, low memory), or null. */
  blocker: string | null;
  holder: LeaseHolder;
  geometry: string;
}

/**
 * A bot's screen as Hermes runs it: Xvnc + Xfce inside the bot's sandbox, and the takeover lease. There is no start:
 * display.start runs in the dashboard's process, which builds its own container for the profile instead of using the
 * gateway's, so the screen only comes up when the bot itself uses computer_use or the browser.
 */
export interface Display {
  status(bot: string): Promise<ScreenStatus>;
  /** Iván takes the keyboard and mouse; the bot's computer_use and browser tools get `human_has_control`. */
  takeOver(bot: string): Promise<ScreenStatus>;
  handBack(bot: string): Promise<ScreenStatus>;
}

export const DISPLAY = Symbol("DISPLAY");

interface HermesStatus {
  running: boolean;
  supported: boolean;
  installed: boolean;
  missing: string[];
  blocker: string | null;
  geometry: string;
  lease: { holder: LeaseHolder };
}

const toStatus = (s: HermesStatus): ScreenStatus => ({
  running: s.running,
  blocker: s.blocker ?? (!s.supported ? "La pantalla no está disponible para este bot" : s.missing.length ? `Faltan ${s.missing.join(", ")} en su computadora` : null),
  holder: s.lease.holder,
  geometry: s.geometry,
});

const CALL_TIMEOUT_MS = 60_000;

/**
 * Hermes' display.* methods over its dashboard's JSON-RPC socket. The takeover lease is keyed by a viewer id the
 * same connection minted (display.observe), so one long-lived socket holds Iván's viewer id per bot; if the socket
 * drops, that id dies with it and the hand-back is forced instead.
 */
export function hermesDisplay(dashboardUrl: string, tokenFile: string): Display {
  let socket: Promise<WebSocket> | null = null;
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const viewers = new Map<string, string>();

  const connect = () =>
    new Promise<WebSocket>((resolve, reject) => {
      const token = readFileSync(tokenFile, "utf8").trim();
      const ws = new WebSocket(`${dashboardUrl.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(token)}`);
      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new HttpException("El dashboard de Hermes no responde. ¿Está corriendo el servicio?", 503));
      ws.onclose = () => {
        socket = null;
        viewers.clear();
        for (const p of pending.values()) p.reject(new HttpException("Se cerró la conexión con Hermes", 502));
        pending.clear();
      };
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
        const waiter = message.id === undefined ? undefined : pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id!);
        if (message.error) waiter.reject(new HttpException(message.error.message ?? "Hermes rechazó la operación", 409));
        else waiter.resolve(message.result);
      };
    });

  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    socket ??= connect().catch((err) => {
      socket = null;
      throw err;
    });
    const ws = await socket;
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HttpException(`Hermes no contestó ${method}`, 504));
      }, CALL_TIMEOUT_MS);
      pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v as T)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  };

  const viewerFor = async (bot: string) => {
    const known = viewers.get(bot);
    if (known) return known;
    const { viewer_id } = await call<{ viewer_id: string }>("display.observe", { profile: bot });
    viewers.set(bot, viewer_id);
    return viewer_id;
  };

  const status = async (bot: string) => toStatus(await call<HermesStatus>("display.status", { profile: bot }));

  return {
    status,
    async takeOver(bot) {
      await call("display.lease.acquire", { profile: bot, viewer_id: await viewerFor(bot), reason: "Iván tomó el control desde Mack" });
      return status(bot);
    },
    async handBack(bot) {
      const viewer = viewers.get(bot);
      await call("display.lease.release", viewer ? { profile: bot, viewer_id: viewer } : { profile: bot, force: true });
      return status(bot);
    },
  };
}

export function dashboardTokenFile(dataDir: string) {
  return join(dataDir, "hermes-dashboard.token");
}
