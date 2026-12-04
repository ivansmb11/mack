import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { HERMES, type Hermes } from "./hermes.js";

export const RELOAD_DEBOUNCE_MS = 5_000;
export const RELOAD_RETRY_MS = 30_000;

/**
 * Restarts the Hermes gateway so bots pick up config they only read at startup (MCP servers, their computer).
 * Hermes refuses a restart while turns, routines or delegations are live; that refusal is the point, so a
 * reload waits and retries instead of interrupting a bot mid-task.
 */
@Injectable()
export class GatewayReloader implements OnModuleDestroy {
  private readonly logger = new Logger(GatewayReloader.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly reasons = new Set<string>();
  debounceMs = RELOAD_DEBOUNCE_MS;
  retryMs = RELOAD_RETRY_MS;

  constructor(@Inject(HERMES) private readonly hermes: Hermes) {}

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  get pending(): string[] {
    return [...this.reasons];
  }

  /** Several requests in a row cost one restart. */
  schedule(reason: string) {
    this.reasons.add(reason);
    this.arm(this.debounceMs);
  }

  /** Restarts now if anything is pending; resolves false when Hermes is busy and a retry stays armed. */
  async flush(): Promise<boolean> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.reasons.size) return true;
    const reasons = this.pending;
    try {
      await this.hermes.restartGateway();
      for (const r of reasons) this.reasons.delete(r);
      this.logger.log(`Gateway reiniciado (${reasons.join(", ")})`);
      return true;
    } catch (err) {
      this.logger.warn(`Hermes sigue ocupado, reintento en ${this.retryMs / 1000}s: ${(err as Error).message.split("\n")[0]}`);
      this.arm(this.retryMs);
      return false;
    }
  }

  private arm(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ms);
    this.timer.unref();
  }
}
