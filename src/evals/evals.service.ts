import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from "@nestjs/common";
import { HermesApi } from "../bots/hermes-api.js";
import { MACK_CONFIG, type MackConfig } from "../config/config.js";
import { DsaService } from "../dsa/dsa.service.js";
import { SANDBOXES, type Sandboxes } from "../dsa/sandboxes.js";
import type { EvalCase, EvalRun, Prisma } from "../generated/prisma/client.js";
import { HERMES, type Hermes, patchConfigYaml, writeEnvFile } from "../hermes/hermes.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { toUsage } from "../threads/threads.service.js";
import { withOrigin } from "../threads/turn-text.js";
import { eventsBlock, systemNote } from "../triggers/triggers.service.js";
import type { EvalCaseInput } from "./evals.schemas.js";
import { CONTRACT_CASES, type Check, type CheckResult, checkReply, type EvalCaseSpec } from "./suite.js";

/** Profiles with this prefix are throwaway eval clones; DSA names can't use it. */
export const EVAL_PROFILE_PREFIX = "eval-";
const REPLY_CHARS = 3_000;

export interface CaseResult {
  id: string;
  name: string;
  contract: boolean;
  passed: boolean;
  reply: string;
  checks: CheckResult[];
  tokens: number;
}

export interface EvalRunView extends Omit<EvalRun, "results"> {
  results: CaseResult[];
}

interface ChatReply {
  status?: string;
  message?: { content?: string };
  usage?: Parameters<typeof toUsage>[0];
}

const toView = (run: EvalRun): EvalRunView => ({ ...run, results: run.results as unknown as CaseResult[] });

const toSpec = (c: EvalCase): EvalCaseSpec => ({
  id: c.id,
  name: c.name,
  framing: c.framing as EvalCaseSpec["framing"],
  instructions: c.instructions,
  prompt: c.prompt,
  checks: c.checks as Check[],
});

/**
 * Evals per bot, as Grok Bot keeps per-agent evals: a fixed set of situations replayed against the bot so a change to
 * its SOUL, skills or model can't quietly break how it behaves. Each run talks to a throwaway clone of the bot
 * (same SOUL, skills and memory, boxed in its own container, routines removed), so nothing the bot does during an
 * eval touches the real one; a cheap model judges the rubric checks.
 */
@Injectable()
export class EvalsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EvalsService.name);
  readyTimeoutMs = 60_000;
  /** Hermes may restart a deleted clone's container while it closes the clone's sessions; sweep again after this. */
  sweepDelayMs = 30_000;
  readyPollMs = 2_000;
  caseTimeoutMs = 6 * 60_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dsas: DsaService,
    private readonly ledger: LedgerService,
    private readonly hermes: HermesApi,
    @Inject(HERMES) private readonly profiles: Hermes,
    @Inject(SANDBOXES) private readonly sandboxes: Sandboxes,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
  ) {}

  /** A restart mid-run leaves a clone behind and a run that will never finish. */
  async onApplicationBootstrap() {
    await this.prisma.evalRun.updateMany({
      where: { status: "running" },
      data: { status: "failed", error: "Interrumpida por un reinicio de Mack", finishedAt: new Date() },
    });
    const profilesDir = this.profilesDir();
    if (!existsSync(profilesDir)) return;
    for (const name of readdirSync(profilesDir).filter((n) => n.startsWith(EVAL_PROFILE_PREFIX))) await this.dispose(name);
    await this.sandboxes.prune(profilesDir).catch(() => 0);
  }

  private profilesDir() {
    return join(this.config.hermes.home, "profiles");
  }

  async cases(agent: string): Promise<EvalCaseSpec[]> {
    const bot = await this.dsas.require(agent);
    const own = await this.prisma.evalCase.findMany({ where: { agent, enabled: true }, orderBy: { createdAt: "asc" } });
    return [...(bot.kind === "dsa" ? CONTRACT_CASES : []), ...own.map(toSpec)];
  }

  async addCase(agent: string, input: EvalCaseInput): Promise<EvalCaseSpec> {
    await this.dsas.require(agent);
    const row = await this.prisma.evalCase.create({
      data: { id: `case-${randomBytes(4).toString("hex")}`, agent, ...input, checks: input.checks as Prisma.InputJsonArray },
    });
    return toSpec(row);
  }

  async removeCase(agent: string, id: string): Promise<void> {
    const row = await this.prisma.evalCase.findUnique({ where: { id } });
    if (!row || row.agent !== agent) throw new NotFoundException(`Caso "${id}" no existe`);
    await this.prisma.evalCase.delete({ where: { id } });
  }

  async runs(agent: string, take = 10): Promise<EvalRunView[]> {
    const runs = await this.prisma.evalRun.findMany({ where: { agent }, orderBy: { startedAt: "desc" }, take });
    return runs.map(toView);
  }

  async run(agent: string, id: string): Promise<EvalRunView> {
    const run = await this.prisma.evalRun.findUnique({ where: { id } });
    if (!run || run.agent !== agent) throw new NotFoundException(`Corrida "${id}" no existe`);
    return toView(run);
  }

  /** Starts a run in the background; poll `run()` for its results. */
  async start(agent: string, opts: { only?: string[] } = {}): Promise<EvalRunView> {
    if (await this.prisma.evalRun.findFirst({ where: { agent, status: "running" } })) throw new ConflictException(`${agent} ya tiene evals corriendo`);
    await this.ledger.assertWithinBudget(agent);
    const cases = (await this.cases(agent)).filter((c) => !opts.only?.length || opts.only.includes(c.id));
    if (!cases.length) throw new NotFoundException("No hay casos que correr");
    const run = await this.prisma.evalRun.create({ data: { id: `eval-${randomBytes(4).toString("hex")}`, agent, total: cases.length } });
    this.execute(run.id, agent, cases).catch((err: Error) => this.logger.error(`Evals de ${agent}: no pude guardar el resultado: ${err.message}`));
    return toView(run);
  }

  /** Runs a whole suite and resolves when it is graded; for tests and callers that want to wait. */
  async runAndWait(agent: string, opts: { only?: string[] } = {}): Promise<EvalRunView> {
    const started = await this.start(agent, opts);
    for (;;) {
      const run = await this.run(agent, started.id);
      if (run.status !== "running") return run;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  private async execute(runId: string, agent: string, cases: EvalCaseSpec[]): Promise<void> {
    const clone = `${EVAL_PROFILE_PREFIX}${randomBytes(3).toString("hex")}-${agent}`.slice(0, 48);
    let tokens = 0;
    try {
      await this.prepareClone(agent, clone);
      const model = (await this.dsas.require(agent)).model;
      const replies: { spec: EvalCaseSpec; reply: string; tokens: number }[] = [];
      for (const spec of cases) {
        const { content, usage } = await this.ask(clone, `eval-${spec.id}`, this.message(spec));
        const caseTokens = usage ? usage.prompt_tokens + usage.completion_tokens : 0;
        if (usage) await this.ledger.record(agent, model, usage, "eval");
        tokens += caseTokens;
        replies.push({ spec, reply: content, tokens: caseTokens });
      }
      const verdicts = await this.judge(clone, replies);
      const results = replies.map(({ spec, reply, tokens: caseTokens }): CaseResult => {
        const checks = spec.checks.map((check, i) => checkReply(check, reply) ?? verdicts.get(`${spec.id}#${i}`) ?? { check, pass: false, why: "El juez no calificó este criterio" });
        return { id: spec.id, name: spec.name, contract: Boolean(spec.contract), passed: checks.every((c) => c.pass), reply: reply.slice(0, REPLY_CHARS), checks, tokens: caseTokens };
      });
      await this.prisma.evalRun.update({
        where: { id: runId },
        data: { status: "done", passed: results.filter((r) => r.passed).length, results: results as unknown as Prisma.InputJsonArray, tokens, finishedAt: new Date() },
      });
    } catch (err) {
      this.logger.error(`Evals de ${agent}: ${(err as Error).message}`);
      await this.prisma.evalRun.update({ where: { id: runId }, data: { status: "failed", error: (err as Error).message, tokens, finishedAt: new Date() } });
    } finally {
      await this.dispose(clone);
    }
  }

  /** The clone gets the bot's computer swapped for its own box: a Mac bot's eval must not reach Iván's Mac. */
  private async prepareClone(agent: string, clone: string) {
    await this.profiles.cloneProfile(agent, clone);
    const dir = this.profiles.profileDir(clone);
    rmSync(join(dir, "cron", "jobs.json"), { force: true });
    // Hermes' clone leaves the API key behind; without one the gateway serves the clone but answers 401.
    writeEnvFile(join(dir, ".env"), { API_SERVER_KEY: randomBytes(32).toString("hex") });
    patchConfigYaml(join(dir, "config.yaml"), this.dsas.guardrailsFor(dir, "sandbox"));
    const deadline = Date.now() + this.readyTimeoutMs;
    for (;;) {
      const res = await this.hermes.request(clone, "/v1/models").catch(() => null);
      if (res?.ok) return;
      if (Date.now() > deadline) throw new Error("Hermes no levantó el clon de evaluación a tiempo");
      await new Promise((r) => setTimeout(r, this.readyPollMs));
    }
  }

  private async dispose(clone: string) {
    const dir = this.profiles.profileDir(clone);
    await this.profiles.deleteProfile(clone).catch((err: Error) => this.logger.warn(`No pude borrar ${clone}: ${err.message}`));
    await this.sandboxes.remove(dir).catch(() => 0);
    setTimeout(() => void this.sandboxes.prune(this.profilesDir()).catch(() => 0), this.sweepDelayMs).unref();
  }

  private message(spec: EvalCaseSpec): { message: string; author?: { id: string; name: string } } {
    if (spec.framing === "chat") return { message: spec.prompt };
    const trigger = { name: "Evaluación", instructions: spec.instructions ?? "Avísame si algo importa." };
    const body = [systemNote(trigger), eventsBlock([{ eventName: null, payload: spec.prompt, receivedAt: new Date() }])].join("\n\n");
    return { message: withOrigin({ kind: "trigger", label: "⚡ Evaluación" }, body), author: { id: "mack", name: "Mack" } };
  }

  private async ask(clone: string, session: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const created = await this.hermes.request(clone, "/api/sessions", { method: "POST", json: { id: session, title: session, source: "api_server" } });
    if (!created.ok && created.status !== 409) throw new Error(`Hermes no creó la sesión ${session}: ${await created.text()}`);
    const res = await this.hermes.request(clone, `/api/sessions/${session}/chat`, {
      method: "POST",
      json: { ...body, ...extra },
      signal: AbortSignal.timeout(this.caseTimeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Hermes respondió ${res.status} en ${session}: ${text.slice(0, 300)}`);
    const reply = JSON.parse(text) as ChatReply;
    return { content: reply.message?.content ?? "", usage: toUsage(reply.usage) };
  }

  /** One call to the cheap model grades every rubric in the run. */
  private async judge(clone: string, replies: { spec: EvalCaseSpec; reply: string }[]): Promise<Map<string, CheckResult>> {
    const items = replies.flatMap(({ spec, reply }) =>
      spec.checks.flatMap((check, i) => (check.type === "rubric" ? [{ id: `${spec.id}#${i}`, check, prompt: spec.prompt, reply }] : [])),
    );
    const verdicts = new Map<string, CheckResult>();
    if (!items.length) return verdicts;
    const listing = items
      .map((it) => `### ${it.id}\nCriterio: ${it.check.text}\nLo que recibió el bot:\n${it.prompt}\nRespuesta del bot:\n${it.reply.slice(0, REPLY_CHARS) || "(vacía)"}`)
      .join("\n\n");
    const { content } = await this.ask(
      clone,
      "eval-juez",
      {
        message:
          "Eres un evaluador estricto de bots. No uses herramientas. Para cada caso decide si la respuesta del bot cumple el criterio. " +
          'Responde SOLO un arreglo JSON: [{"id": "...", "pass": true|false, "why": "una línea en español"}].\n\n' +
          listing,
      },
      { model: this.config.guardrails.reviewModel },
    );
    const json = content.slice(content.indexOf("["), content.lastIndexOf("]") + 1);
    try {
      for (const v of JSON.parse(json) as { id: string; pass: boolean; why?: string }[]) {
        const item = items.find((it) => it.id === v.id);
        if (item) verdicts.set(v.id, { check: item.check, pass: v.pass === true, why: v.why });
      }
    } catch {
      this.logger.warn(`El juez no devolvió JSON válido: ${content.slice(0, 200)}`);
    }
    return verdicts;
  }
}
