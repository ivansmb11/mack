import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { DsaService } from "../dsa/dsa.service.js";
import { HERMES, type Hermes } from "../hermes/hermes.js";
import { readUnmeteredSessions, usageSource } from "../ledger/hermes-sessions.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { BotsService } from "./bots.service.js";

export const BUDGET_SWEEP_MS = 60_000;

/**
 * Makes a bot's budget a hard stop. Chat and background turns are refused before they start, but routines run on
 * Hermes' own scheduler and delegated helpers inside a turn, so this meters what they spent from Hermes' session
 * store and, once the bot is over budget, pauses its routines until a new month or a higher budget lets it back in.
 * A turn already running finishes, so a bot can go over by at most one turn.
 */
@Injectable()
export class BudgetGuard implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BudgetGuard.name);
  private timer?: NodeJS.Timeout;
  private sweeping: Promise<void> = Promise.resolve();

  constructor(
    private readonly dsas: DsaService,
    private readonly ledger: LedgerService,
    private readonly bots: BotsService,
    @Inject(HERMES) private readonly profiles: Hermes,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.sweep(), BUDGET_SWEEP_MS);
    this.timer.unref();
    void this.sweep();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.sweeping;
  }

  /** One pass over every bot; overlapping calls wait for the pass in flight instead of starting another. */
  sweep(): Promise<void> {
    this.sweeping = this.sweeping.then(async () => {
      for (const agent of await this.dsas.list()) {
        await this.meter(agent.name).catch((err: Error) => this.logger.warn(`No pude medir a ${agent.name}: ${err.message}`));
        await this.enforce(agent.name).catch((err: Error) => this.logger.warn(`Presupuesto de ${agent.name}: ${err.message}`));
      }
    }).catch((err: Error) => this.logger.warn(`Revisión de presupuestos falló: ${err.message}`));
    return this.sweeping;
  }

  private async meter(name: string) {
    const prefix = `hermes:${name}:`;
    const seen = await this.ledger.recordedRefs(prefix);
    for (const s of readUnmeteredSessions(this.profiles.profileDir(name))) {
      const ref = prefix + s.id;
      if (seen.has(ref)) continue;
      const usage = { prompt_tokens: s.inputTokens, completion_tokens: s.outputTokens };
      await this.ledger.record(name, s.model, usage, usageSource(s.source), { ref, at: s.endedAt });
    }
  }

  private async enforce(name: string) {
    const over = await this.ledger.overBudget(name);
    const paused = await this.ledger.budgetPausedRoutines(name);
    if (over) {
      const running = (await this.bots.routines(name)).filter((r) => r.enabled);
      if (!running.length) return;
      for (const r of running) await this.bots.routineAction(name, r.id, "pause");
      await this.ledger.setBudgetPausedRoutines(name, [...new Set([...paused, ...running.map((r) => r.id)])]);
      this.logger.log(`${name} se pasó de su presupuesto (${over}): pausé ${running.length} rutina(s)`);
    } else if (paused.length) {
      const existing = new Set((await this.bots.routines(name)).map((r) => r.id));
      for (const id of paused.filter((id) => existing.has(id))) await this.bots.routineAction(name, id, "resume");
      await this.ledger.setBudgetPausedRoutines(name, []);
      this.logger.log(`${name} volvió a tener presupuesto: reanudé sus rutinas`);
    }
  }
}
