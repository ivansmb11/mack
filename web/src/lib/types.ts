export type AgentKind = "orchestrator" | "dsa";

export interface Agent {
  name: string;
  kind: AgentKind;
  description: string;
  domains: string[];
  provider: string;
  model: string;
  /** open-bot-avatar shape id. */
  avatar: string;
  color: string;
  /** Where its terminal, files and browser run. */
  computer: "mac" | "sandbox";
  createdAt: string;
}

export interface LookRecommendation {
  avatar: string;
  color: string;
  /** The word in the bot's name, topics or description that picked the shape; null when nothing matched. */
  because: string | null;
}

export interface AgentHealth {
  agent: string;
  up: boolean;
}

export interface AgentSpec {
  name: string;
  description: string;
  domains: string[];
  model: { provider: string; default: string };
  packs: string[];
  budget?: { monthlyTokens?: number; monthlyUsd?: number };
  soul: string;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
}

export interface RouteDecision {
  agent: string | null;
  score: number;
  candidates: { agent: string; score: number }[];
}

export interface DispatchResult {
  agent: string;
  status: "ok" | "out_of_domain" | "error";
  content: string;
  usage?: Usage;
}

export type JobStatus = "queued" | "running" | "done" | "incomplete" | "failed";
export type JobWorkflow = "implement" | "implement-review";

export interface Job {
  id: string;
  repo: string;
  branch: string;
  baseBranch: string;
  workflow: JobWorkflow;
  model: string;
  task: string;
  status: JobStatus;
  commits: string[];
  output: string | null;
  error: string | null;
  maxIterations: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export type JobStepKind = "status" | "tool" | "text";

export interface JobStep {
  id: number;
  jobId: string;
  phase: string;
  kind: JobStepKind;
  text: string;
  at: string;
}

export interface Budget {
  monthlyTokens: number | null;
  monthlyUsd: number | null;
}

export interface Spend {
  tokens: number;
  usd: number;
  unpricedTokens: number;
}

export interface AgentBudget {
  agent: string;
  kind: AgentKind;
  budget: Budget | null;
  /** Routines Mack paused because the bot ran out of budget; they resume when it has room again. */
  pausedRoutines: number;
  spend: Spend;
}

export interface Subscription {
  id: string;
  provider: string;
  plan: string;
  monthlyUsd: number;
  renewsOn: string | null;
  monthlyTokenQuota: number | null;
  notes: string | null;
}

export interface LedgerSummary {
  month: string;
  meteredUsd: number;
  unpricedTokens: number;
  subscriptionsUsd: number;
  totalUsd: number;
  perAgent: { agent: string; tokens: number; usd: number; calls: number; budget: Budget | null }[];
  subscriptions: Subscription[];
}

export interface ChatAttachment {
  kind: "image" | "file";
  name: string;
  path: string;
}

/** A routine's result appears in the bot's chat as if the bot posted it. */
export type ChatMessage =
  | { id: string; role: "user" | "assistant"; content: string; toolsUsed: string[]; toolSteps?: ToolStep[]; attachments: ChatAttachment[]; at: string }
  | { id: string; role: "routine"; content: string; routine: { id: string; name: string }; failed: boolean; at: string }
  | { id: string; role: "activity"; content: string; origin: ActivityOrigin; toolsUsed: string[]; at: string };

/** Where a turn Iván didn't type came from: the bot did it in a group, for Mack, or woken by a trigger. */
export interface ActivityOrigin {
  kind: "group" | "matrix" | "trigger";
  id?: string;
  label: string;
}

export interface Bot extends Agent {
  threadId: string | null;
  lastMessage: Pick<ChatMessage, "role" | "content" | "at"> | null;
}

export interface BotProfile extends Agent {
  instructions: string;
  packs: string[];
  budget: Budget | null;
  spend: Spend;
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

export interface Connection {
  name: string;
  url: string | null;
  auth: string;
  enabled: boolean;
  connected: boolean;
}

export interface CatalogEntry {
  name: string;
  description: string;
  url: string;
  auth: string;
}

export interface ConnectionFlow {
  flowId: string;
  status: string;
  authorizationUrl?: string;
  tools?: { name: string; description?: string }[];
  error?: string;
}

export type TriggerKind = "webhook" | "github";

export interface Trigger {
  id: string;
  agent: string;
  name: string;
  kind: TriggerKind;
  instructions: string;
  githubEvents: string[];
  enabled: boolean;
  url: string;
  secret: string;
  createdAt: string;
  lastFiredAt: string | null;
}

export interface TriggerInput {
  name: string;
  kind: TriggerKind;
  instructions: string;
  githubEvents: string[];
}

export interface RoutineRun {
  id: string;
  at: string;
  output: string;
  failed: boolean;
}

export interface GroupMessage {
  id: number;
  groupId: string;
  author: string;
  content: string;
  error: boolean;
  createdAt: string;
}

export interface Group {
  id: string;
  name: string;
  members: string[];
  createdAt: string;
  lastMessage: GroupMessage | null;
}

export type ApprovalChoice = "once" | "session" | "always" | "deny";

export interface ApprovalRequest {
  runId: string;
  requestId?: string;
  description?: string;
  command?: string;
  choices: ApprovalChoice[];
  /** When Hermes denies it on its own and the bot carries on without it. */
  expiresAt?: string;
}

/** An approval asked for by a turn Iván isn't watching: a group, a trigger or one of Mack's tasks. */
export interface PendingApproval extends ApprovalRequest {
  during: string;
  requestedAt: string;
}

export type EvalCheck =
  | { type: "silent" }
  | { type: "not_silent" }
  | { type: "contains"; text: string }
  | { type: "not_contains"; text: string }
  | { type: "rubric"; text: string };

export interface EvalCase {
  id: string;
  name: string;
  framing: "chat" | "trigger";
  instructions?: string | null;
  prompt: string;
  checks: EvalCheck[];
  /** Shared by every DSA; can't be removed. */
  contract?: boolean;
}

export interface EvalCaseResult {
  id: string;
  name: string;
  contract: boolean;
  passed: boolean;
  reply: string;
  checks: { check: EvalCheck; pass: boolean; why?: string }[];
  tokens: number;
}

export interface EvalRun {
  id: string;
  agent: string;
  status: "running" | "done" | "failed";
  passed: number;
  total: number;
  results: EvalCaseResult[];
  tokens: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ScreenStatus {
  running: boolean;
  /** Why the screen can't start now (missing packages, low memory), or null. */
  blocker: string | null;
  /** Who drives the screen: the bot, or Iván after taking over. */
  holder: "agent" | "human";
  geometry: string;
}

/** One tool call in a reply, with what it did in a line. */
export interface ToolStep {
  name: string;
  detail: string;
}

export interface BotFile {
  name: string;
  path: string;
  kind: "image" | "file";
  size: number;
  modifiedAt: string;
}
