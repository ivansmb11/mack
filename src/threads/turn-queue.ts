export type TurnPriority = "owner" | "background";

interface Waiter {
  priority: TurnPriority;
  label: string;
  grant: () => void;
}

interface Lane {
  running: string | null;
  waiting: Waiter[];
}

export class TurnQueueTimeoutError extends Error {}

/**
 * One turn at a time per bot, because a Hermes session runs one agent loop at a time. Iván's own messages
 * skip ahead of waiting background work (groups, Mack's tasks, triggers), as an owner's message does in
 * Grok Bot; a turn already running is left to finish rather than cut off mid-action.
 */
export class TurnQueue {
  private readonly lanes = new Map<string, Lane>();

  running(bot: string): string | null {
    return this.lanes.get(bot)?.running ?? null;
  }

  /** Resolves with a release function once the bot is free for this turn. */
  acquire(bot: string, priority: TurnPriority, label: string, timeoutMs?: number): Promise<() => void> {
    const lane = this.lane(bot);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        priority,
        label,
        grant: () => {
          clearTimeout(timer);
          lane.running = label;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            lane.running = null;
            this.next(bot, lane);
          });
        },
      };
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              lane.waiting = lane.waiting.filter((w) => w !== waiter);
              reject(new TurnQueueTimeoutError(`${bot} siguió ocupado con "${lane.running}" demasiado tiempo`));
            }, timeoutMs);
      timer?.unref();

      if (priority === "owner") {
        const firstBackground = lane.waiting.findIndex((w) => w.priority === "background");
        lane.waiting.splice(firstBackground < 0 ? lane.waiting.length : firstBackground, 0, waiter);
      } else {
        lane.waiting.push(waiter);
      }
      if (lane.running === null) this.next(bot, lane);
    });
  }

  private next(bot: string, lane: Lane) {
    const waiter = lane.waiting.shift();
    if (waiter) waiter.grant();
    else this.lanes.delete(bot);
  }

  private lane(bot: string): Lane {
    let lane = this.lanes.get(bot);
    if (!lane) this.lanes.set(bot, (lane = { running: null, waiting: [] }));
    return lane;
  }
}
