import type { AvatarState } from "open-bot-avatar";
import { type PendingAttachment } from "@/lib/attachments";
import type { ApprovalChoice, ApprovalRequest } from "@/lib/types";

export interface ToolRun {
  name: string;
  preview?: string;
  state: "running" | "done" | "failed";
}

export interface LiveTurn {
  user: string;
  attachments: PendingAttachment[];
  reply: string;
  tools: ToolRun[];
  runId?: string;
  approval?: ApprovalRequest;
  error?: string;
  /** History length when the turn started; later rows are this turn, already shown live. */
  historyCount: number;
  /** What the bot was finishing elsewhere when Iván wrote; his message runs right after. */
  waitingFor?: string;
}

/** What the bot's face shows while a turn is in flight. */
export function faceState(turn: LiveTurn | null): AvatarState {
  if (!turn) return "idle";
  if (turn.error) return "blocked";
  if (turn.approval) return "waiting";
  if (turn.tools.some((t) => t.state === "running")) return "working";
  return turn.reply ? "working" : "thinking";
}


export function applyEvent(turn: LiveTurn, event: string, data: Record<string, unknown>): LiveTurn {
  switch (event) {
    case "assistant.delta":
      return { ...turn, reply: turn.reply + String(data.delta ?? "") };
    case "assistant.completed":
      return { ...turn, reply: String(data.content ?? turn.reply) };
    case "tool.started":
      return { ...turn, tools: [...turn.tools, { name: String(data.tool_name), preview: data.preview ? String(data.preview) : undefined, state: "running" }] };
    case "tool.completed":
    case "tool.failed": {
      const i = turn.tools.findIndex((t) => t.state === "running" && t.name === data.tool_name);
      if (i < 0) return turn;
      const tools = turn.tools.with(i, { ...turn.tools[i], state: event === "tool.failed" ? "failed" : "done" });
      return { ...turn, tools };
    }
    case "approval.request":
      return {
        ...turn,
        approval: {
          runId: String(data.run_id),
          requestId: data.request_id ? String(data.request_id) : undefined,
          description: data.description ? String(data.description) : undefined,
          command: data.command ? String(data.command) : undefined,
          choices: (data.choices as ApprovalChoice[] | undefined) ?? ["once", "deny"],
        },
      };
    case "mack.approval_deadline":
      return turn.approval && (!data.request_id || data.request_id === turn.approval.requestId)
        ? { ...turn, approval: { ...turn.approval, expiresAt: String(data.expires_at) } }
        : turn;
    case "mack.waiting":
      return { ...turn, waitingFor: String(data.label ?? "otra tarea") };
    case "run.started":
      return { ...turn, runId: String(data.run_id), waitingFor: undefined };
    case "error":
      return { ...turn, error: String(data.message ?? "Algo falló") };
    default:
      return turn;
  }
}
