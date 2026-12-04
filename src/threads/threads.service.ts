import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { HermesApi } from "../bots/hermes-api.js";
import { type RoutinePost, readRoutinePosts } from "../bots/routine-runs.js";
import { DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import type { Usage } from "../ledger/ledger.schemas.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { TurnQueue } from "./turn-queue.js";
import { type Origin, withOrigin, withRoutineContext } from "./turn-text.js";

const TURN_TIMEOUT_MS = 15 * 60_000;
/** A background turn gives up if the bot stays busy this long, so a stuck run can't pile up work forever. */
const BACKGROUND_WAIT_MS = 20 * 60_000;

interface SessionUsage {
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
}

export interface BackgroundTurn {
  status: "ok" | "error";
  content: string;
  usage?: Usage;
}

export const toUsage = (u?: SessionUsage | null): Usage | undefined =>
  u && (u.input_tokens || u.output_tokens || u.prompt_tokens || u.completion_tokens)
    ? { prompt_tokens: u.input_tokens ?? u.prompt_tokens ?? 0, completion_tokens: u.output_tokens ?? u.completion_tokens ?? 0 }
    : undefined;

/**
 * Each bot has ONE continuous Hermes session, as a Grok Bot does: Iván's chat, group turns, Mack's tasks and
 * trigger events all run in it, one at a time, so the bot remembers what it did everywhere.
 */
@Injectable()
export class ThreadsService {
  readonly queue = new TurnQueue();

  constructor(
    private readonly dsas: DsaService,
    private readonly ledger: LedgerService,
    private readonly hermes: HermesApi,
    @Inject(HERMES) private readonly profiles: Hermes,
  ) {}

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
   * Runs a turn Iván didn't type in the bot's own thread and returns its answer. Waits behind whatever the bot
   * is doing; throws BudgetExceededError before spending anything when the bot is out of budget.
   */
  async background(name: string, origin: Origin, body: string, source: string): Promise<BackgroundTurn> {
    const agent = await this.dsas.require(name);
    await this.ledger.assertWithinBudget(name);
    const release = await this.queue.acquire(name, "background", origin.label, BACKGROUND_WAIT_MS);
    try {
      const thread = await this.thread(name);
      const unseen = await this.unseenRoutineResults(name, thread);
      const res = await this.hermes.request(name, `/api/sessions/${thread}/chat`, {
        method: "POST",
        json: { message: withRoutineContext(withOrigin(origin, body), unseen), author: { id: "mack", name: "Mack" } },
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      });
      const text = await res.text();
      if (!res.ok) return { status: "error", content: `HTTP ${res.status}: ${text}` };
      const reply = JSON.parse(text) as { status?: string; message?: { content?: string }; usage?: SessionUsage };
      const usage = toUsage(reply.usage);
      if (usage) await this.ledger.record(name, agent.model, usage, source);
      const content = reply.message?.content ?? "";
      return { status: reply.status === "failed" || reply.status === "error" ? "error" : "ok", content, usage };
    } finally {
      release();
    }
  }
}
