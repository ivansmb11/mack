import { randomBytes } from "node:crypto";
import { BadRequestException, HttpException, Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { HermesApi } from "../bots/hermes-api.js";
import { type RoutinePost, readRoutinePosts } from "../bots/routine-runs.js";
import { DsaService } from "../dsa/dsa.service.js";
import type { Prisma, Turn } from "../generated/prisma/client.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import type { Usage } from "../ledger/ledger.schemas.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { parseEventData, readSse } from "../bots/sse.js";
import { type MackConfig, MACK_CONFIG } from "../config/config.js";
import { type ApprovalRequestEvent, PendingApprovals, toPendingApproval } from "./pending-approvals.js";
import { TurnQueue } from "./turn-queue.js";
import { type Origin, type OriginKind, withOrigin, withRoutineContext } from "./turn-text.js";

const TURN_TIMEOUT_MS = 15 * 60_000;
/** A background turn gives up if the bot stays busy this long, so a stuck run can't pile up work forever. */
const BACKGROUND_WAIT_MS = 20 * 60_000;
/** Covers a gateway restart (MCP servers reconnect in ~30 s) or a short crash, without hammering it. */
export const GATEWAY_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 40_000, 60_000];
const THREAD_SCAN_LIMIT = 80;

interface SessionUsage {
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
}

interface ThreadRow {
  role: string;
  content: string | null;
  tool_calls?: unknown[] | null;
}

export interface BackgroundTurn {
  status: "ok" | "error";
  content: string;
  usage?: Usage;
  /** What the kind's finisher returned, e.g. the group message it posted. */
  handled?: unknown;
}

/**
 * Acts on a finished turn: posts the group message, records the trigger run. Runs exactly once per turn, live or
 * after a restart; `recovered` says no caller is waiting, so the finisher must carry on any follow-up itself.
 */
export type TurnFinisher = (turn: Turn, outcome: BackgroundTurn, recovered: boolean) => Promise<unknown>;

export interface JournalOptions {
  /** Lets a caller tie its own records to the turn before it runs. */
  id?: string;
  context?: Prisma.InputJsonObject;
}

export const newTurnId = () => `turn-${randomBytes(6).toString("hex")}`;

export const toUsage = (u?: SessionUsage | null): Usage | undefined =>
  u && (u.input_tokens || u.output_tokens || u.prompt_tokens || u.completion_tokens)
    ? { prompt_tokens: u.input_tokens ?? u.prompt_tokens ?? 0, completion_tokens: u.output_tokens ?? u.completion_tokens ?? 0 }
    : undefined;

const isGatewayDown = (err: unknown) => err instanceof HttpException && err.getStatus() === 503;
const isGatewayHiccup = (status: number) => status === 502 || status === 503 || status === 504;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Each bot has ONE continuous Hermes session, as a Grok Bot does: Iván's chat, group turns, Mack's tasks and
 * trigger events all run in it, one at a time, so the bot remembers what it did everywhere. Turns Iván didn't
 * type are journaled so a restart of Mack or of the gateway resumes them instead of losing or repeating them.
 */
@Injectable()
export class ThreadsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ThreadsService.name);
  readonly queue = new TurnQueue();
  private readonly finishers = new Map<OriginKind, TurnFinisher>();
  retryDelaysMs = GATEWAY_RETRY_DELAYS_MS;
  pollMs = 3_000;
  /** How long a resumed turn waits for Hermes to finish a reply it was writing when Mack went down. */
  resumeWaitMs = 10 * 60_000;

  constructor(
    private readonly dsas: DsaService,
    private readonly ledger: LedgerService,
    private readonly hermes: HermesApi,
    private readonly prisma: PrismaService,
    @Inject(HERMES) private readonly profiles: Hermes,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
    private readonly approvals: PendingApprovals,
  ) {}

  /** A turn may sit silent while Hermes holds it for an approval, so it gets that long on top of its own time. */
  private get turnTimeoutMs() {
    return TURN_TIMEOUT_MS + this.config.guardrails.approvalMinutes * 60_000;
  }

  onApplicationBootstrap() {
    void this.resume().catch((err: Error) => this.logger.error(`No pude retomar turnos: ${err.message}`));
  }

  onFinished(kind: OriginKind, finisher: TurnFinisher) {
    this.finishers.set(kind, finisher);
  }

  /** The bot's one continuous conversation, created on first use. */
  async thread(name: string): Promise<string> {
    const agent = await this.dsas.require(name);
    if (agent.threadId) return agent.threadId;
    const id = `mack-${name}`;
    const res = await this.hermes.request(name, "/api/sessions", {
      method: "POST",
      json: { id, title: `Chat con ${name}`, source: "api_server" },
    });
    if (!res.ok && res.status !== 409) throw new BadRequestException(`Hermes no creó el chat de ${name}: ${await res.text()}`);
    await this.dsas.setThread(name, id);
    return id;
  }

  /** Routine results posted after the thread's last message. Best-effort: a hiccup here mustn't block the turn. */
  async unseenRoutineResults(name: string, threadId: string): Promise<RoutinePost[]> {
    try {
      const { data } = await this.hermes.json<{ data: { timestamp: number }[] }>(
        name,
        `/api/sessions/${threadId}/messages?limit=1&order=latest`,
      );
      const seenUntil = data[0] ? new Date(data[0].timestamp * 1000).toISOString() : "";
      return readRoutinePosts(this.profiles.profileDir(name)).filter((p) => p.at > seenUntil);
    } catch {
      return [];
    }
  }

  /**
   * Runs a turn Iván didn't type in the bot's own thread and returns its answer once the kind's finisher has
   * acted on it. Waits behind whatever the bot is doing; throws BudgetExceededError before journaling anything
   * when the bot is out of budget.
   */
  async background(name: string, origin: Origin, body: string, source: string, journal: JournalOptions = {}): Promise<BackgroundTurn> {
    await this.dsas.require(name);
    await this.ledger.assertWithinBudget(name);
    const turn = await this.prisma.turn.create({
      data: {
        id: journal.id ?? newTurnId(),
        agent: name,
        kind: origin.kind,
        origin: { ...origin },
        body,
        source,
        context: journal.context ?? {},
      },
    });
    return this.execute(turn, false);
  }

  /** Picks up turns a restart interrupted: replies already in the thread are collected, unsent turns run now. */
  async resume(): Promise<void> {
    const open = await this.prisma.turn.findMany({ where: { status: { not: "done" } }, orderBy: { createdAt: "asc" } });
    if (open.length) this.logger.log(`Retomando ${open.length} turno(s) interrumpido(s)`);
    const byAgent = new Map<string, Turn[]>();
    for (const turn of open) byAgent.set(turn.agent, [...(byAgent.get(turn.agent) ?? []), turn]);
    await Promise.all(
      [...byAgent.values()].map(async (turns) => {
        for (const turn of turns) await this.execute(turn, true).catch((err: Error) => this.logger.error(`Turno ${turn.id}: ${err.message}`));
      }),
    );
  }

  private async execute(turn: Turn, recovered: boolean): Promise<BackgroundTurn> {
    const origin = { ...(turn.origin as unknown as Origin), turn: turn.id };
    let outcome: BackgroundTurn;
    if (recovered && turn.kind === "matrix" && turn.status === "queued") {
      // Mack's own call already failed when the control plane went down, and Mack may have asked again.
      outcome = { status: "error", content: "Interrumpido por un reinicio de Mack antes de empezar." };
    } else {
      outcome = await this.runInThread(turn, origin, recovered).catch((err: Error) => ({ status: "error" as const, content: err.message }));
    }
    return this.finish(turn, outcome, recovered);
  }

  private async runInThread(turn: Turn, origin: Origin, recovered: boolean): Promise<BackgroundTurn> {
    const release = await this.queue.acquire(turn.agent, "background", origin.label, BACKGROUND_WAIT_MS);
    try {
      const thread = await this.thread(turn.agent);
      if (turn.status === "running") {
        const found = await this.findInThread(turn.agent, thread, turn.id);
        if (found.sent) return found.reply !== null ? { status: "ok", content: found.reply } : this.awaitReply(turn.agent, thread, turn.id);
      }
      await this.prisma.turn.update({ where: { id: turn.id }, data: { status: "running", attempts: { increment: 1 }, startedAt: new Date() } });
      const unseen = await this.unseenRoutineResults(turn.agent, thread);
      return await this.send(turn, thread, withRoutineContext(withOrigin(origin, turn.body), unseen), recovered);
    } finally {
      release();
    }
  }

  /** Sends the turn, retrying while the gateway is restarting; never sends it twice if Hermes already got it. */
  private async send(turn: Turn, thread: string, message: string, recovered: boolean): Promise<BackgroundTurn> {
    let lastError = "";
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await this.hermes.request(turn.agent, `/api/sessions/${thread}/chat/stream`, {
          method: "POST",
          json: { message, author: { id: "mack", name: "Mack" } },
          signal: AbortSignal.timeout(this.turnTimeoutMs),
        });
      } catch (err) {
        if (!isGatewayDown(err)) throw err;
        lastError = (err as Error).message;
      }
      if (res && !isGatewayHiccup(res.status)) return this.readReply(turn, thread, res, recovered);
      if (res) lastError = `HTTP ${res.status}: ${await res.text()}`;

      const delay = this.retryDelaysMs[attempt];
      if (delay === undefined) return { status: "error", content: `El gateway de Hermes no volvió a tiempo (${lastError})` };
      await sleep(delay);
      const found = await this.findInThread(turn.agent, thread, turn.id).catch(() => ({ sent: false, reply: null }));
      if (found.sent) return found.reply !== null ? { status: "ok", content: found.reply } : this.awaitReply(turn.agent, thread, turn.id);
    }
  }

  /**
   * Reads the turn's stream so an approval the bot asks for reaches Iván while Hermes holds the turn for it. If the
   * stream breaks after Hermes took the turn, the bot keeps working, so the reply is collected from the thread.
   */
  private async readReply(turn: Turn, thread: string, res: Response, recovered: boolean): Promise<BackgroundTurn> {
    if (!res.ok || !res.body) return { status: "error", content: `HTTP ${res.status}: ${await res.text()}` };
    const during = (turn.origin as unknown as Origin).label;
    const runs = new Set<string>();
    let content = "";
    let usage: Usage | undefined;
    let failure: string | undefined;
    try {
      for await (const { events } of readSse(res.body, this.turnTimeoutMs)) {
        for (const e of events) {
          const data = parseEventData<Record<string, unknown>>(e.data) ?? {};
          if (typeof data.run_id === "string") runs.add(data.run_id);
          if (e.event === "approval.request") {
            const approval = toPendingApproval(turn.agent, during, data as ApprovalRequestEvent, this.config.guardrails.approvalMinutes * 60);
            if (approval) this.approvals.add(approval);
          } else if (e.event === "approval.responded" && typeof data.run_id === "string") this.approvals.resolve(data.run_id);
          else if (e.event === "assistant.completed") content = String(data.content ?? "");
          else if (e.event === "run.completed") usage = toUsage(data.usage as SessionUsage | undefined);
          else if (e.event === "run.failed" || e.event === "run.cancelled") failure = String(data.error ?? e.event);
          else if (e.event === "error") failure = String(data.message ?? "Hermes falló");
        }
      }
    } catch (err) {
      this.logger.warn(`Se cortó el stream de ${turn.agent} (${(err as Error).message}); busco la respuesta en su hilo`);
      return this.awaitReply(turn.agent, thread, turn.id);
    } finally {
      for (const run of runs) this.approvals.resolve(run);
    }
    const agent = await this.dsas.get(turn.agent);
    if (usage && agent) await this.ledger.record(turn.agent, agent.model, usage, recovered ? `${turn.source}:resumed` : turn.source);
    if (failure && !content) return { status: "error", content: failure, usage };
    return { status: failure ? "error" : "ok", content, usage };
  }

  /** Hermes got the turn but hadn't answered when the connection dropped; it keeps working, so wait for the reply. */
  private async awaitReply(agent: string, thread: string, turnId: string): Promise<BackgroundTurn> {
    const deadline = Date.now() + this.resumeWaitMs;
    while (Date.now() < deadline) {
      await sleep(this.pollMs);
      const found = await this.findInThread(agent, thread, turnId).catch(() => ({ sent: true, reply: null }));
      if (found.reply !== null) return { status: "ok", content: found.reply };
    }
    return { status: "error", content: "Hermes recibió la tarea pero no terminó de responder." };
  }

  /** Whether the bot's thread has this turn, and its final answer if it got that far. */
  private async findInThread(agent: string, thread: string, turnId: string): Promise<{ sent: boolean; reply: string | null }> {
    const { data } = await this.hermes.json<{ data: ThreadRow[] }>(
      agent,
      `/api/sessions/${thread}/messages?limit=${THREAD_SCAN_LIMIT}&order=latest`,
    );
    // order=latest returns the latest rows, oldest first.
    const rows = data;
    const tag = `"turn":"${turnId}"`;
    const start = rows.findIndex((r) => r.role === "user" && r.content?.includes(tag));
    if (start < 0) return { sent: false, reply: null };
    let reply: string | null = null;
    for (const row of rows.slice(start + 1)) {
      if (row.role === "user") break;
      if (row.role === "assistant" && !row.tool_calls?.length && row.content?.trim()) reply = row.content;
    }
    return { sent: true, reply };
  }

  private async finish(turn: Turn, outcome: BackgroundTurn, recovered: boolean): Promise<BackgroundTurn> {
    const finisher = this.finishers.get(turn.kind as OriginKind);
    let handled: unknown;
    try {
      handled = finisher ? await finisher(turn, outcome, recovered) : undefined;
    } catch (err) {
      this.logger.error(`El cierre del turno ${turn.id} (${turn.kind}) falló: ${(err as Error).message}`);
    }
    await this.prisma.turn.update({
      where: { id: turn.id },
      data: { status: "done", reply: outcome.content, failed: outcome.status === "error", finishedAt: new Date() },
    });
    return { ...outcome, handled };
  }
}
