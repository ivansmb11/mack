import { Inject, Injectable } from "@nestjs/common";
import { MACK_CONFIG, type MackConfig } from "../config/config.js";
import { DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { MatrixService } from "../matrix/matrix.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { TriggersService } from "../triggers/triggers.service.js";
import { BotsService, type Routine } from "./bots.service.js";
import { readRoutinePosts } from "./routine-runs.js";

export const CHECKIN_ROUTINE = "Check-in diario";
const CHECKIN_PROMPT = "Haz tu check-in diario siguiendo la skill mack-checkin.";
const DEFAULT_SCHEDULE = "30 8 * * *";
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A budget this full is worth a heads-up before it hard-stops the bot. */
const BUDGET_WARNING = 0.8;
const RENEWAL_NOTICE_DAYS = 3;
const MAX_OUTPUT_CHARS = 1500;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export interface CheckinDigest {
  since: string;
  until: string;
  botsDown: string[];
  budgets: { agent: string; used: number; limit: number; unit: "tokens" | "usd"; pct: number }[];
  routines: { agent: string; routine: string; at: string; failed: boolean; output: string }[];
  factory: {
    finished: { id: string; repo: string; status: string; task: string; finishedAt: string | null; error: string | null }[];
    active: { queued: number; running: number };
  };
  renewals: { id: string; provider: string; plan: string; monthlyUsd: number; renewsOn: string }[];
  /** Eval runs that finished with failures: a bot drifting from how it should behave. */
  evals: { agent: string; passed: number; total: number; failing: string[]; at: string | null }[];
}

/**
 * Facts for Mack's daily check-in, gathered deterministically so the model only judges what matters
 * and never has to remember what happened across bots.
 */
@Injectable()
export class CheckinService {
  constructor(
    private readonly dsas: DsaService,
    private readonly bots: BotsService,
    private readonly matrix: MatrixService,
    private readonly ledger: LedgerService,
    private readonly prisma: PrismaService,
    private readonly triggers: TriggersService,
    @Inject(HERMES) private readonly profiles: Hermes,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
  ) {}

  async digest(since = new Date(Date.now() - DEFAULT_WINDOW_MS), now = new Date()): Promise<CheckinDigest> {
    const [health, budgets, finished, active, subscriptions, evalRuns] = await Promise.all([
      this.matrix.health(),
      this.ledger.budgets(),
      this.prisma.factoryJob.findMany({ where: { finishedAt: { gte: since } }, orderBy: { finishedAt: "asc" } }),
      this.prisma.factoryJob.groupBy({ by: ["status"], where: { status: { in: ["queued", "running"] } }, _count: { _all: true } }),
      this.ledger.listSubscriptions(),
      this.prisma.evalRun.findMany({ where: { status: "done", finishedAt: { gte: since } }, orderBy: { finishedAt: "asc" } }),
    ]);
    const count = (status: string) => active.find((a) => a.status === status)?._count._all ?? 0;

    return {
      since: since.toISOString(),
      until: now.toISOString(),
      botsDown: health.filter((h) => !h.up).map((h) => h.agent),
      budgets: budgets.flatMap(({ agent, budget, spend }) => {
        if (!budget) return [];
        const limits = [
          budget.monthlyTokens !== null && { used: spend.tokens, limit: budget.monthlyTokens, unit: "tokens" as const },
          budget.monthlyUsd !== null && { used: spend.usd, limit: budget.monthlyUsd, unit: "usd" as const },
        ].filter((l) => l !== false);
        return limits
          .map((l) => ({ agent, ...l, pct: l.limit > 0 ? Math.round((l.used / l.limit) * 100) : 100 }))
          .filter((l) => l.pct >= BUDGET_WARNING * 100);
      }),
      routines: await this.routineResults(since),
      factory: {
        finished: finished.map((j) => ({
          id: j.id,
          repo: j.repo,
          status: j.status,
          task: clip(j.task, 200),
          finishedAt: j.finishedAt?.toISOString() ?? null,
          error: j.error && clip(j.error, 500),
        })),
        active: { queued: count("queued"), running: count("running") },
      },
      renewals: subscriptions.flatMap(({ id, provider, plan, monthlyUsd, renewsOn }) => {
        if (!renewsOn) return [];
        const days = daysUntil(renewsOn, now);
        return days >= 0 && days <= RENEWAL_NOTICE_DAYS ? [{ id, provider, plan, monthlyUsd, renewsOn }] : [];
      }),
      evals: evalRuns
        .filter((r) => r.passed < r.total)
        .map((r) => ({
          agent: r.agent,
          passed: r.passed,
          total: r.total,
          failing: (r.results as { name: string; passed: boolean }[]).filter((c) => !c.passed).map((c) => c.name),
          at: r.finishedAt?.toISOString() ?? null,
        })),
    };
  }

  /** Creates Mack's daily check-in routine unless one already exists; safe to call repeatedly. */
  async enable(opts: { schedule?: string; timezone?: string } = {}): Promise<Routine> {
    const mack = this.config.hermes.orchestrator;
    const existing = (await this.bots.routines(mack)).find((r) => r.name === CHECKIN_ROUTINE);
    if (existing) return existing;
    return this.bots.createRoutine(mack, {
      name: CHECKIN_ROUTINE,
      prompt: CHECKIN_PROMPT,
      schedule: opts.schedule ?? DEFAULT_SCHEDULE,
      timezone: opts.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  }

  private async routineResults(since: Date): Promise<CheckinDigest["routines"]> {
    const agents = await this.dsas.list();
    const posts = await Promise.all(
      agents.map(async (a) => [...readRoutinePosts(this.profiles.profileDir(a.name)), ...(await this.triggers.posts(a.name))]),
    );
    return agents
      .flatMap((a, i) =>
        posts[i]
          // The check-in's own past posts are not news to itself.
          .filter((p) => p.at >= since.toISOString() && !(a.kind === "orchestrator" && p.routine.name === CHECKIN_ROUTINE))
          .map((p) => ({ agent: a.name, routine: p.routine.name, at: p.at, failed: p.failed, output: clip(p.output, MAX_OUTPUT_CHARS) })),
      )
      .sort((a, b) => a.at.localeCompare(b.at));
  }
}

function daysUntil(isoDate: string, now: Date): number {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((Date.parse(`${isoDate}T00:00:00Z`) - today) / 86_400_000);
}
