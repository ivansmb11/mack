import { Injectable } from "@nestjs/common";

export interface PendingApproval {
  agent: string;
  runId: string;
  requestId?: string;
  description?: string;
  command?: string;
  choices: string[];
  /** What the bot was doing when it asked: "Grupo: Viaje a CDMX", "Trigger: deploys"… */
  during: string;
  requestedAt: string;
  /** When Hermes denies it on its own and the bot carries on without it. */
  expiresAt: string;
}

/** The `approval.request` event Hermes streams when a command needs Iván. */
export interface ApprovalRequestEvent {
  run_id?: string;
  request_id?: string;
  description?: string;
  command?: string;
  choices?: string[];
  timeout_s?: number;
}

export function toPendingApproval(agent: string, during: string, event: ApprovalRequestEvent, fallbackTimeoutS: number, now = new Date()): PendingApproval | null {
  if (!event.run_id) return null;
  const timeoutS = typeof event.timeout_s === "number" && event.timeout_s > 0 ? event.timeout_s : fallbackTimeoutS;
  return {
    agent,
    runId: event.run_id,
    requestId: event.request_id,
    description: event.description,
    command: event.command,
    choices: event.choices?.length ? event.choices : ["once", "deny"],
    during,
    requestedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + timeoutS * 1000).toISOString(),
  };
}

/**
 * Approvals asked for by turns nobody is watching (groups, triggers, Mack's tasks). Hermes holds the bot until
 * Iván answers or the approval times out, so they only need to live as long as the turn: kept in memory, gone
 * once answered, expired, or the turn is over.
 */
@Injectable()
export class PendingApprovals {
  private readonly byRun = new Map<string, PendingApproval>();

  add(approval: PendingApproval) {
    this.byRun.set(approval.runId, approval);
  }

  resolve(runId: string) {
    this.byRun.delete(runId);
  }

  list(agent?: string, now = Date.now()): PendingApproval[] {
    for (const [runId, a] of this.byRun) if (Date.parse(a.expiresAt) <= now) this.byRun.delete(runId);
    return [...this.byRun.values()].filter((a) => !agent || a.agent === agent).sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  }
}
