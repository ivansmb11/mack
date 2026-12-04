import { homedir } from "node:os";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { Response } from "express";
import { type AgentRecord, DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import { LedgerService } from "../ledger/ledger.service.js";
import type { RoutineInput } from "./bots.schemas.js";
import { HermesApi } from "./hermes-api.js";
import { type Attachment, type AttachmentInput, buildTurn, extractAttachments, extractDeliverables, resolveAttachment } from "./attachments.js";
import { ThreadsService, toUsage } from "../threads/threads.service.js";
import { type Origin, readOrigin, withoutRoutineContext, withRoutineContext } from "../threads/turn-text.js";
import { isSilentReply, type RoutinePost, type RoutineRun, readRoutinePosts, readRuns } from "./routine-runs.js";
import { openSse, readSse } from "./sse.js";

export type ChatMessage =
  | { id: string; role: "user" | "assistant"; content: string; toolsUsed: string[]; attachments: Attachment[]; at: string }
  | { id: string; role: "routine"; content: string; routine: RoutinePost["routine"]; failed: boolean; at: string }
  | { id: string; role: "activity"; content: string; origin: Origin; toolsUsed: string[]; at: string };

export interface BotSummary extends AgentRecord {
  lastMessage: Pick<ChatMessage, "role" | "content" | "at"> | null;
}

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  schedule: string;
  enabled: boolean;
  state: string;
  timezone: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}

interface HermesMessage {
  id: number;
  role: string;
  content: string | null;
  tool_calls: { function?: { name?: string } }[] | null;
  tool_name: string | null;
  timestamp: number;
}

interface HermesJob {
  id: string;
  name: string;
  prompt: string;
  schedule_display: string;
  enabled: boolean;
  state: string;
  timezone?: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

interface HermesUsage {
  input_tokens?: number;
  output_tokens?: number;
}

interface HermesRunStatus {
  execution_generation?: number;
  pending_controls?: { prompt_id: string; kind: string }[];
}

const JOB_ID = /^[a-f0-9]{12}$/;

const toIso = (seconds: number) => new Date(seconds * 1000).toISOString();

const toRoutine = (j: HermesJob): Routine => ({
  id: j.id,
  name: j.name,
  prompt: j.prompt,
  schedule: j.schedule_display,
  enabled: j.enabled,
  state: j.state,
  timezone: j.timezone ?? null,
  nextRunAt: j.next_run_at,
  lastRunAt: j.last_run_at,
  lastStatus: j.last_status,
  lastError: j.last_error,
});

/**
 * Folds Hermes' transcript (tool calls, tool results, metadata rows) into the chat a person reads. Turns from
 * groups, Mack or triggers show as the bot's activity instead of as Iván's messages; silent ones disappear.
 */
export function toChat(rows: HermesMessage[], profileDir = ""): ChatMessage[] {
  const chat: ChatMessage[] = [];
  let pendingTools: string[] = [];
  let origin: Origin | null = null;
  for (const row of rows) {
    if (row.role === "assistant" && row.tool_calls?.length)
      pendingTools.push(...row.tool_calls.map((c) => c.function?.name ?? "herramienta"));
    if ((row.role !== "user" && row.role !== "assistant") || !row.content?.trim()) continue;
    if (row.role === "user") {
      origin = readOrigin(row.content);
      if (origin) continue;
    }
    const at = toIso(row.timestamp);
    if (row.role === "assistant" && origin) {
      if (!isSilentReply(row.content)) chat.push({ id: String(row.id), role: "activity", origin, content: row.content, toolsUsed: pendingTools, at });
      origin = null;
      pendingTools = [];
      continue;
    }
    const { content, attachments } =
      row.role === "user" ? extractAttachments(profileDir, withoutRoutineContext(row.content)) : extractDeliverables(profileDir, homedir(), row.content);
    chat.push({ id: String(row.id), role: row.role, content, toolsUsed: row.role === "assistant" ? pendingTools : [], attachments, at });
    if (row.role === "assistant") pendingTools = [];
  }
  return chat;
}

const toPost = (p: RoutinePost): ChatMessage => ({
  id: `routine:${p.routine.id}:${p.id}`,
  role: "routine",
  content: p.output,
  routine: p.routine,
  failed: p.failed,
  at: p.at,
});

/**
 * Bots are DSAs (and Mack) presented as persistent teammates: one continuous Hermes session per bot,
 * routines as Hermes cron jobs, and approvals answered from the chat.
 */
@Injectable()
export class BotsService {
  constructor(
    private readonly dsas: DsaService,
    private readonly ledger: LedgerService,
    private readonly hermes: HermesApi,
    @Inject(HERMES) private readonly profiles: Hermes,
    private readonly threads: ThreadsService,
  ) {}

  async list(): Promise<BotSummary[]> {
    const agents = await this.dsas.list();
    return Promise.all(agents.map(async (a) => ({ ...a, lastMessage: await this.lastMessage(a).catch(() => null) })));
  }

  async profile(name: string) {
    const [agent, spec, budget, spend] = await Promise.all([
      this.dsas.require(name),
      this.dsas.spec(name),
      this.ledger.getBudget(name),
      this.ledger.monthSpend(name),
    ]);
    return { ...agent, instructions: spec.soul, packs: spec.packs, budget, spend };
  }

  private async lastMessage(agent: AgentRecord): Promise<BotSummary["lastMessage"]> {
    const thread = await this.threadTail(agent, 8).catch(() => []);
    const post = this.routinePosts(agent.name, 1).map(toPost).at(-1);
    const last = [...thread, ...(post ? [post] : [])].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    return last ? { role: last.role, content: last.content, at: last.at } : null;
  }

  private async threadTail(agent: AgentRecord, limit: number): Promise<ChatMessage[]> {
    if (!agent.threadId) return [];
    const { data } = await this.hermes.json<{ data: HermesMessage[] }>(
      agent.name,
      `/api/sessions/${agent.threadId}/messages?limit=${limit}&order=latest`,
    );
    return toChat(data, this.profiles.profileDir(agent.name));
  }

  private routinePosts(name: string, perRoutine = 20): RoutinePost[] {
    return readRoutinePosts(this.profiles.profileDir(name), perRoutine);
  }

  thread(name: string): Promise<string> {
    return this.threads.thread(name);
  }

  /** The thread plus every routine result, in the order they happened, so routines read as the bot posting. */
  async messages(name: string): Promise<ChatMessage[]> {
    const agent = await this.dsas.require(name);
    const [thread, posts] = [await this.threadTail(agent, 500), this.routinePosts(name).map(toPost)];
    return [...thread, ...posts].sort((a, b) => a.at.localeCompare(b.at));
  }

  /**
   * Relays one turn of Hermes' session stream to the browser. Iván's message skips ahead of queued background
   * turns; if the bot is mid-turn elsewhere, the browser hears what it's finishing first. The upstream is read to
   * the end even if the browser leaves, so the bot finishes, the turn lands in its thread and usage is metered.
   */
  async chat(name: string, message: string, attachments: AttachmentInput[], res: Response): Promise<void> {
    const agent = await this.dsas.require(name);
    await this.ledger.assertWithinBudget(name);
    const thread = await this.thread(name);

    const send = openSse(res);
    const busyWith = this.threads.queue.running(name);
    if (busyWith) send("mack.waiting", { label: busyWith });
    const release = await this.threads.queue.acquire(name, "owner", "chat con Iván");
    try {
      const unseen = await this.threads.unseenRoutineResults(name, thread);
      const upstream = await this.hermes.request(name, `/api/sessions/${thread}/chat/stream`, {
        method: "POST",
        json: {
          message: buildTurn(this.profiles.profileDir(name), withRoutineContext(message, unseen), attachments),
          author: { id: "ivan", name: "Iván" },
        },
      });
      if (!upstream.ok || !upstream.body) {
        send("error", { message: `${name} no aceptó el mensaje: ${await upstream.text()}` });
        return;
      }
      for await (const { chunk, events } of readSse(upstream.body)) {
        if (!res.writableEnded && !res.destroyed) res.write(chunk);
        for (const e of events) {
          if (e.event !== "run.completed") continue;
          const usage = toUsage((JSON.parse(e.data) as { usage?: HermesUsage }).usage);
          if (usage) await this.ledger.record(name, agent.model, usage, "chat");
        }
      }
    } finally {
      release();
      res.end();
    }
  }

  async attachment(name: string, path: string): Promise<string> {
    await this.dsas.require(name);
    return resolveAttachment(this.profiles.profileDir(name), path);
  }

  async approve(name: string, runId: string, choice: string, requestId?: string): Promise<void> {
    const run = `/v1/runs/${encodeURIComponent(runId)}`;
    const status = await this.hermes.json<HermesRunStatus>(name, run);
    // With session authority on, Hermes rejects (invalid_params) any body that isn't exactly
    // {request_id, execution_generation, choice}; the generation only appears on the run status.
    const json =
      typeof status.execution_generation === "number"
        ? {
            choice,
            execution_generation: status.execution_generation,
            request_id: requestId ?? status.pending_controls?.find((p) => p.kind === "approval")?.prompt_id,
          }
        : { choice, ...(requestId && { request_id: requestId }) };
    await this.hermes.json(name, `${run}/approval`, { method: "POST", json });
  }

  async stopRun(name: string, runId: string): Promise<void> {
    await this.hermes.json(name, `/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", json: {} });
  }

  async routines(name: string): Promise<Routine[]> {
    await this.dsas.require(name);
    const { jobs } = await this.hermes.json<{ jobs: HermesJob[] }>(name, "/api/jobs?include_disabled=true");
    return jobs.map(toRoutine);
  }

  async createRoutine(name: string, input: RoutineInput): Promise<Routine> {
    await this.dsas.require(name);
    const { job } = await this.hermes.json<{ job: HermesJob }>(name, "/api/jobs", {
      method: "POST",
      json: { ...input, deliver: "local" },
    });
    return toRoutine(job);
  }

  async updateRoutine(name: string, id: string, patch: Partial<RoutineInput>): Promise<Routine> {
    const { job } = await this.hermes.json<{ job: HermesJob }>(name, `/api/jobs/${this.jobId(id)}`, { method: "PATCH", json: patch });
    return toRoutine(job);
  }

  async routineAction(name: string, id: string, action: "pause" | "resume" | "run"): Promise<void> {
    await this.hermes.json(name, `/api/jobs/${this.jobId(id)}/${action}`, { method: "POST", json: {} });
  }

  async removeRoutine(name: string, id: string): Promise<void> {
    await this.hermes.json(name, `/api/jobs/${this.jobId(id)}`, { method: "DELETE" });
  }

  async routineRuns(name: string, id: string, limit = 20): Promise<RoutineRun[]> {
    await this.dsas.require(name);
    return readRuns(this.profiles.profileDir(name), this.jobId(id), limit);
  }

  private jobId(id: string): string {
    if (!JOB_ID.test(id)) throw new BadRequestException("Rutina inválida");
    return id;
  }
}
