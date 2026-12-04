import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { parse } from "yaml";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { Response } from "express";
import { type AgentRecord, DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes, patchConfigYaml } from "../hermes/hermes.js";
import { LedgerService } from "../ledger/ledger.service.js";
import type { RoutineInput } from "./bots.schemas.js";
import { HermesApi } from "./hermes-api.js";
import { type Attachment, type AttachmentInput, attachmentKind, buildTurn, extractAttachments, extractDeliverables, resolveAttachment } from "./attachments.js";
import { type MackConfig, MACK_CONFIG } from "../config/config.js";
import { type ApprovalRequestEvent, type PendingApproval, PendingApprovals, toPendingApproval } from "../threads/pending-approvals.js";
import { ThreadsService, toUsage } from "../threads/threads.service.js";
import { type Origin, readOrigin, withoutRoutineContext, withRoutineContext } from "../threads/turn-text.js";
import { isSilentReply, type RoutinePost, type RoutineRun, readRoutinePosts, readRuns } from "./routine-runs.js";
import { parseEventData, readSse, SseIdleError, type SseSend, streamSse } from "./sse.js";

export type ChatMessage =
  | { id: string; role: "user" | "assistant"; content: string; toolsUsed: string[]; toolSteps: ToolStep[]; attachments: Attachment[]; at: string }
  | { id: string; role: "routine"; content: string; routine: RoutinePost["routine"]; failed: boolean; at: string }
  | { id: string; role: "activity"; content: string; origin: Origin; toolsUsed: string[]; at: string };

/** One tool call the bot made, with what it did in a line ("pkill chromium", "click", "https://…"). */
export interface ToolStep {
  name: string;
  detail: string;
}

const STEP_DETAIL_CHARS = 240;
/** The argument that best says what a call did, per the tools bots use most; otherwise the first string argument. */
const DETAIL_ARGS = ["command", "code", "action", "url", "query", "path", "goal", "text"];

function toStep(call: { function?: { name?: string; arguments?: string } }): ToolStep {
  const name = call.function?.name ?? "herramienta";
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.function?.arguments ?? "{}") as Record<string, unknown>;
  } catch {
    // Truncated or non-JSON arguments: the name alone still says what happened.
  }
  const key = DETAIL_ARGS.find((k) => typeof args[k] === "string") ?? Object.keys(args).find((k) => typeof args[k] === "string");
  const detail = key ? String(args[key]).replace(/\s+/g, " ").trim() : "";
  return { name, detail: detail.length > STEP_DETAIL_CHARS ? `${detail.slice(0, STEP_DETAIL_CHARS)}…` : detail };
}

export interface BotFile {
  name: string;
  /** Relative to the profile dir: what the attachment download endpoint takes. */
  path: string;
  kind: "image" | "file";
  size: number;
  modifiedAt: string;
}

const FILE_FOLDERS = ["salida", "notas"];
const MAX_LISTED_FILES = 200;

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
  tool_calls: { function?: { name?: string; arguments?: string } }[] | null;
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
/** Hermes streams tool progress, so this much silence means the turn is stuck and is holding the bot's lane. */
const CHAT_IDLE_MS = 15 * 60_000;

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
  let pendingSteps: ToolStep[] = [];
  let origin: Origin | null = null;
  for (const row of rows) {
    if (row.role === "assistant" && row.tool_calls?.length)
      for (const call of row.tool_calls) {
        const step = toStep(call);
        pendingTools.push(step.name);
        pendingSteps.push(step);
      }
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
      pendingSteps = [];
      continue;
    }
    const { content, attachments } =
      row.role === "user" ? extractAttachments(profileDir, withoutRoutineContext(row.content)) : extractDeliverables(profileDir, homedir(), row.content);
    const assistant = row.role === "assistant";
    chat.push({ id: String(row.id), role: row.role, content, toolsUsed: assistant ? pendingTools : [], toolSteps: assistant ? pendingSteps : [], attachments, at });
    if (assistant) {
      pendingTools = [];
      pendingSteps = [];
    }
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
    private readonly approvals: PendingApprovals,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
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

    let browserLeft = false;
    res.once("close", () => (browserLeft = true));
    await streamSse(res, async (send) => {
      const busyWith = this.threads.queue.running(name);
      if (busyWith) send("mack.waiting", { label: busyWith });
      const release = await this.threads.queue.acquire(name, "owner", "chat con Iván");
      try {
        // Iván stopped the message while it waited for the lane: it was never sent, so don't send it now.
        if (browserLeft) return;
        await this.relayTurn(name, agent.model, thread, message, attachments, res, send);
      } catch (err) {
        if (err instanceof SseIdleError) send("error", { message: `${name} dejó de responder (${err.message}); solté su turno.` });
        else throw err;
      } finally {
        release();
      }
    });
  }

  private async relayTurn(name: string, model: string, thread: string, message: string, attachments: AttachmentInput[], res: Response, send: SseSend) {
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
    for await (const { chunk, events } of readSse(upstream.body, CHAT_IDLE_MS)) {
      if (!res.writableEnded && !res.destroyed) res.write(chunk);
      for (const e of events) {
        if (e.event === "approval.request") {
          const approval = toPendingApproval(name, "chat", parseEventData<ApprovalRequestEvent>(e.data) ?? {}, this.config.guardrails.approvalMinutes * 60);
          if (approval) send("mack.approval_deadline", { request_id: approval.requestId, expires_at: approval.expiresAt });
        }
        if (e.event !== "run.completed") continue;
        const usage = toUsage(parseEventData<{ usage?: HermesUsage }>(e.data)?.usage);
        if (usage) await this.ledger.record(name, model, usage, "chat");
      }
    }
  }

  /** What the bot has delivered to Iván (the contract's /workspace/salida) and its notes, newest first. */
  async files(name: string): Promise<BotFile[]> {
    await this.dsas.require(name);
    const profileDir = this.profiles.profileDir(name);
    const files: BotFile[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) {
          const { size, mtime } = statSync(path);
          files.push({ name: entry.name, path: relative(profileDir, path), kind: attachmentKind(entry.name), size, modifiedAt: mtime.toISOString() });
        }
      }
    };
    for (const folder of FILE_FOLDERS) walk(join(profileDir, "workspace", folder));
    return files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, MAX_LISTED_FILES);
  }

  /** Command kinds Iván approved with "Permitir siempre"; Hermes keeps them in the profile's config. */
  async allowlist(name: string): Promise<string[]> {
    await this.dsas.require(name);
    const path = join(this.profiles.profileDir(name), "config.yaml");
    if (!existsSync(path)) return [];
    const list = (parse(readFileSync(path, "utf8")) as { command_allowlist?: unknown } | null)?.command_allowlist;
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  }

  /** Hermes re-reads hand edits to the allowlist on its own, so no gateway reload is needed. */
  async revokeAllowed(name: string, pattern: string): Promise<string[]> {
    const remaining = (await this.allowlist(name)).filter((p) => p !== pattern);
    patchConfigYaml(join(this.profiles.profileDir(name), "config.yaml"), { command_allowlist: remaining });
    return remaining;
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
    this.approvals.resolve(runId);
  }

  async pendingApprovals(name: string): Promise<PendingApproval[]> {
    await this.dsas.require(name);
    return this.approvals.list(name);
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
