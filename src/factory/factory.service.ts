import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { type MackConfig, MACK_CONFIG, PROJECT_ROOT } from "../config/config.js";
import type { FactoryJob, FactoryStep, JobStatus } from "../generated/prisma/client.js";
import { PacksService } from "../packs/packs.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AGENT_RUNNER, type AgentRunner, type JobStep, SANDBOX_JANITOR, type SandboxJanitor } from "./agent-runner.js";
import type { JobSpec } from "./factory.schemas.js";

const OUTPUT_TAIL_CHARS = 4_000;
const STEP_TEXT_CHARS = 2_000;
const STEPS_PAGE = 500;
const MAX_ATTEMPTS = 2;

export type Job = Omit<FactoryJob, "commits" | "workflow"> & { commits: string[]; workflow: JobSpec["workflow"] };

const toJob = ({ commits, workflow, ...job }: FactoryJob): Job => ({
  ...job,
  commits: commits as string[],
  workflow: workflow === "implement_review" ? "implement-review" : "implement",
});

const promptFile = (name: string) => join(PROJECT_ROOT, "factory/prompts", `${name}.md`);
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function gitToplevel(path: string): string | null {
  try {
    return git(path, "rev-parse", "--show-toplevel");
  } catch {
    return null;
  }
}

/**
 * Factory: a persistent queue of AFK coding agents run through Sandcastle, one Docker sandbox and one
 * branch per job. Jobs never push and never move the repo's checked-out branch; merging is left to Iván.
 */
@Injectable()
export class FactoryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FactoryService.name);
  private readonly inFlight = new Set<Promise<void>>();
  private active = 0;
  private pumping = false;
  /** Set on shutdown so no new job is claimed while Prisma disconnects; claimed jobs are requeued on the next boot. */
  private stopping = false;
  private claiming: Promise<void> = Promise.resolve();
  private repump = false;
  private readonly factoryConfig: MackConfig["factory"];
  private readonly roots: string[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly packs: PacksService,
    @Inject(AGENT_RUNNER) private readonly runner: AgentRunner,
    @Inject(SANDBOX_JANITOR) private readonly janitor: SandboxJanitor,
    @Inject(MACK_CONFIG) config: MackConfig,
  ) {
    this.factoryConfig = config.factory;
    this.roots = config.factory.repoRoots.filter(existsSync).map((r) => realpathSync(r));
  }

  /**
   * A job a restart cut off goes back in the queue: Sandcastle reuses its branch and worktree, so the retry starts
   * from the commits it already made. After MAX_ATTEMPTS it fails, so a job that crashes Mack can't loop forever.
   */
  async onApplicationBootstrap() {
    const removed = await this.janitor().catch((err: Error) => (this.logger.warn(`No pude limpiar sandboxes huérfanos: ${err.message}`), 0));
    if (removed) this.logger.log(`Quité ${removed} sandbox(es) huérfano(s) de una corrida interrumpida`);
    const interrupted = await this.prisma.factoryJob.findMany({ where: { status: "running" }, select: { id: true, attempts: true } });
    for (const job of interrupted) {
      const retry = job.attempts < MAX_ATTEMPTS;
      await this.prisma.factoryJob.update({
        where: { id: job.id },
        data: retry
          ? { status: "queued", startedAt: null }
          : { status: "failed", error: `interrumpido por reinicios ${job.attempts} veces`, finishedAt: new Date() },
      });
      if (retry) await this.prisma.factoryStep.create({ data: { jobId: job.id, phase: "setup", kind: "status", text: "Mack se reinició a media corrida; se retoma en la misma rama", at: new Date() } });
    }
    this.pump();
  }

  async submit(spec: JobSpec): Promise<Job> {
    const repo = this.resolveRepo(spec.repo);
    const id = `job-${randomBytes(4).toString("hex")}`;
    this.excludeSandcastleArtifacts(repo);
    const job = await this.prisma.factoryJob.create({
      data: {
        id,
        repo,
        branch: spec.branch ?? `mack/${id}`,
        baseBranch: spec.baseBranch ?? git(repo, "rev-parse", "--abbrev-ref", "HEAD"),
        workflow: spec.workflow === "implement-review" ? "implement_review" : "implement",
        model: spec.model ?? this.factoryConfig.defaultModel,
        task: spec.task,
        maxIterations: spec.maxIterations,
        setupCommand: spec.setupCommand,
      },
    });
    this.pump();
    return toJob(job);
  }

  async get(id: string): Promise<Job> {
    const job = await this.prisma.factoryJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException(`Job "${id}" not found`);
    return toJob(job);
  }

  /** Timeline of a job, oldest first; pass the last seen step id as `after` to poll for new ones. */
  async steps(id: string, after = 0): Promise<FactoryStep[]> {
    await this.get(id);
    return this.prisma.factoryStep.findMany({ where: { jobId: id, id: { gt: after } }, orderBy: { id: "asc" }, take: STEPS_PAGE });
  }

  async list(limit = 50): Promise<Job[]> {
    return (await this.prisma.factoryJob.findMany({ orderBy: { createdAt: "desc" }, take: limit })).map(toJob);
  }

  async onModuleDestroy() {
    this.stopping = true;
    await this.claiming;
  }

  /** Resolves once every queued and running job has finished. */
  async drain(): Promise<void> {
    while (this.inFlight.size) await Promise.all(this.inFlight);
  }

  /** Claims as many queued jobs as there are free slots; re-runs if called again while claiming. */
  private pump(): void {
    if (this.pumping) {
      this.repump = true;
      return;
    }
    if (this.stopping) return;
    this.pumping = true;
    this.claiming = this.trackClaim(
      (async () => {
        do {
          this.repump = false;
          const free = this.factoryConfig.maxConcurrent - this.active;
          if (free <= 0 || this.stopping) break;
          for (const job of await this.claimNext(free)) {
            this.active++;
            this.track(this.execute(job).finally(() => (this.active--, this.pump())));
          }
        } while (this.repump);
      })()
        .catch((err) => this.logger.error(`Factory queue error: ${err}`))
        .finally(() => (this.pumping = false)),
    );
  }

  private trackClaim(p: Promise<unknown>): Promise<void> {
    this.track(p);
    return p.then(() => undefined);
  }

  private track(p: Promise<unknown>): void {
    const tracked = p.then(
      () => undefined,
      (err: Error) => this.logger.error(`Factory job error: ${err.message}`),
    );
    this.inFlight.add(tracked);
    void tracked.finally(() => this.inFlight.delete(tracked));
  }

  private claimNext(limit: number): Promise<FactoryJob[]> {
    return this.prisma.$transaction(async (tx) => {
      const queued = await tx.factoryJob.findMany({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, take: limit });
      await tx.factoryJob.updateMany({
        where: { id: { in: queued.map((j) => j.id) } },
        data: { status: "running", startedAt: new Date(), attempts: { increment: 1 } },
      });
      return queued;
    });
  }

  private async execute(job: FactoryJob): Promise<void> {
    const timeline = this.timeline(job.id);
    try {
      const result = await this.runner({
        id: job.id,
        repo: job.repo,
        branch: job.branch,
        baseBranch: job.baseBranch,
        model: job.model,
        maxIterations: job.maxIterations,
        setupCommand: job.setupCommand ?? undefined,
        imageName: this.factoryConfig.imageName,
        skillsDirs: await Promise.all(this.packs.resolve(this.factoryConfig.skillPacks).map((p) => this.packs.vendor(p))),
        promptFiles: { implement: promptFile("implement"), review: job.workflow === "implement_review" ? promptFile("review") : null },
        promptArgs: { TASK: job.task, BRANCH: job.branch, BASE: job.baseBranch },
        onStep: timeline.record,
      });
      await timeline.flushed();
      await this.finish(job.id, result.completed ? "done" : "incomplete", { commits: result.commits, output: result.output });
    } catch (err) {
      await timeline.flushed();
      await this.finish(job.id, "failed", { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Writes steps one at a time so their autoincrement ids keep the order the runner emitted them in. */
  private timeline(jobId: string) {
    let chain = Promise.resolve();
    const record = ({ text, ...step }: JobStep) => {
      chain = chain
        .then(() => this.prisma.factoryStep.create({ data: { jobId, text: text.slice(0, STEP_TEXT_CHARS), ...step } }))
        .then(
          () => undefined,
          (err) => this.logger.warn(`Could not record step for ${jobId}: ${err}`),
        );
    };
    return { record, flushed: () => chain };
  }

  private async finish(id: string, status: JobStatus, fields: { commits?: string[]; output?: string; error?: string }) {
    await this.prisma.factoryJob.update({
      where: { id },
      data: {
        status,
        commits: fields.commits ?? [],
        output: fields.output?.slice(-OUTPUT_TAIL_CHARS) ?? null,
        error: fields.error ?? null,
        finishedAt: new Date(),
      },
    });
  }

  private resolveRepo(input: string): string {
    const candidate = resolve(input.replace(/^~(?=\/)/, homedir()));
    if (!existsSync(candidate)) throw new BadRequestException(`Repo ${candidate} does not exist`);
    const path = realpathSync(candidate);
    if (!this.roots.some((root) => path === root || path.startsWith(root + sep)))
      throw new BadRequestException(`Repo ${path} is outside factory.repoRoots (${this.roots.join(", ")})`);
    if (gitToplevel(path) !== path) throw new BadRequestException(`${path} is not the root of a git repo`);
    return path;
  }

  /** Sandcastle keeps worktrees and logs in <repo>/.sandcastle; hide them locally without touching tracked files. */
  private excludeSandcastleArtifacts(repo: string) {
    const exclude = resolve(repo, git(repo, "rev-parse", "--git-path", "info/exclude"));
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!current.split("\n").includes(".sandcastle/"))
      appendFileSync(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}.sandcastle/\n`);
  }
}
