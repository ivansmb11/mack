import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, del, patch, post, put } from "@/lib/api";
import type {
  Agent,
  AgentBudget,
  AgentHealth,
  AgentSpec,
  Bot,
  PendingApproval,
  BotProfile,
  Budget,
  ChatMessage,
  Group,
  GroupMessage,
  LookRecommendation,
  Routine,
  RoutineRun,
  DispatchResult,
  Job,
  JobStep,
  JobWorkflow,
  LedgerSummary,
  RouteDecision,
  ScreenStatus,
  BotFile,
  Subscription,
  Trigger,
  TriggerInput,
  EvalCase,
  EvalRun,
  CatalogEntry,
  Connection,
  ConnectionFlow,
} from "@/lib/types";

type Look = { avatar: string; color: string };

export const keys = {
  bots: ["bots"],
  bot: (name: string) => ["bots", name],
  screen: (name: string) => ["bots", name, "screen"],
  files: (name: string) => ["bots", name, "files"],
  allowlist: (name: string) => ["bots", name, "allowlist"],
  approvals: (name: string) => ["bots", name, "approvals"],
  messages: (name: string) => ["bots", name, "messages"],
  routines: (name: string) => ["bots", name, "routines"],
  routineRuns: (name: string, id: string) => ["bots", name, "routines", id, "runs"],
  triggers: (name: string) => ["bots", name, "triggers"],
  connections: (name: string) => ["bots", name, "connections"],
  evalCases: (name: string) => ["bots", name, "evals", "cases"],
  evalRuns: (name: string) => ["bots", name, "evals", "runs"],
  catalog: ["connections", "catalog"],
  groups: ["groups"],
  groupMessages: (id: string) => ["groups", id, "messages"],
  agents: ["agents"],
  health: ["agents", "health"],
  templates: ["templates"],
  jobs: ["jobs"],
  jobSteps: (id: string) => ["jobs", id, "steps"],
  ledger: ["ledger"],
  budgets: ["ledger", "budgets"],
} as const;

const ACTIVE_JOB = new Set(["queued", "running"]);

export const useAgents = () => useQuery({ queryKey: keys.agents, queryFn: () => api<Agent[]>("/api/agents") });
export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: () => api<AgentHealth[]>("/api/agents/health"), refetchInterval: 30_000 });
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The look Mack gives a bot nobody picked one for; refreshes as its name and topics are typed. */
export function useRecommendedLook(bot: { name: string; description?: string; domains?: string[] }, enabled = true) {
  const settled = useDebounced(JSON.stringify(bot), 300);
  return useQuery({
    queryKey: ["recommended-look", settled],
    queryFn: () => post<LookRecommendation>("/api/agents/recommend-look", JSON.parse(settled)),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export const useTemplates = () => useQuery({ queryKey: keys.templates, queryFn: () => api<AgentSpec[]>("/api/templates") });
export const useJobs = () =>
  useQuery({
    queryKey: keys.jobs,
    queryFn: () => api<Job[]>("/api/factory/jobs?limit=50"),
    refetchInterval: (q) => (q.state.data?.some((j) => ACTIVE_JOB.has(j.status)) ? 4_000 : 30_000),
  });
/** A job's timeline; while it runs, polls only for steps newer than the last one already held. */
export function useJobSteps(id: string, live: boolean) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: keys.jobSteps(id),
    queryFn: async () => {
      const held = client.getQueryData<JobStep[]>(keys.jobSteps(id)) ?? [];
      const after = held.at(-1)?.id ?? 0;
      const fresh = await api<JobStep[]>(`/api/factory/jobs/${id}/steps?after=${after}`);
      return fresh.length ? [...held, ...fresh] : held;
    },
    refetchInterval: live ? 2_000 : false,
  });
  const { refetch } = query;
  // The last steps land just before the job flips to finished; one more read once it stops being live catches them.
  useEffect(() => {
    if (!live) void refetch();
  }, [live, refetch]);
  return query;
}
export const useLedger = () => useQuery({ queryKey: keys.ledger, queryFn: () => api<LedgerSummary>("/api/ledger/summary") });
export const useBudgets = () => useQuery({ queryKey: keys.budgets, queryFn: () => api<AgentBudget[]>("/api/ledger/budgets") });

const fail = (err: Error) => toast.error(err.message);

export function useCreateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ({ template: string; name?: string } & Partial<Look>) | { yaml: string } | { spec: Partial<AgentSpec> & Partial<Look> }) =>
      "yaml" in input
        ? api<Agent>("/api/agents", { method: "POST", yaml: input.yaml })
        : "spec" in input
          ? post<Agent>("/api/agents", input.spec)
          : post<Agent>(`/api/templates/${input.template}/instantiate`, {
              ...(input.name && { name: input.name }),
              ...(input.color && { color: input.color }),
              ...(input.avatar && { avatar: input.avatar }),
            }),
    onSuccess: (agent) => {
      toast.success(`${agent.name} ya es parte del equipo. Hermes lo levanta en menos de 30 s.`);
      qc.invalidateQueries({ queryKey: keys.agents });
      qc.invalidateQueries({ queryKey: keys.bots });
      qc.invalidateQueries({ queryKey: keys.budgets });
    },
    onError: fail,
  });
}

export function useAgentAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, action }: { name: string; action: "start" | "stop" | "remove" }) =>
      action === "remove" ? del(`/api/agents/${name}`) : post(`/api/agents/${name}/${action}`),
    onSuccess: (_, { name, action }) => {
      toast.success({ start: `${name} reactivado.`, stop: `${name} estacionado.`, remove: `${name} eliminado.` }[action]);
      qc.invalidateQueries({ queryKey: keys.agents });
      qc.invalidateQueries({ queryKey: keys.bots });
    },
    onError: fail,
  });
}

export const useRoute = () =>
  useMutation({ mutationFn: (task: string) => post<RouteDecision>("/api/matrix/route", { task }), onError: fail });

export function useDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tasks: { task: string; agent?: string; context?: string }[]) =>
      tasks.length === 1
        ? post<DispatchResult>("/api/matrix/dispatch", tasks[0]).then((r) => [r])
        : post<DispatchResult[]>("/api/matrix/fanout", tasks),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.ledger }),
    onError: fail,
  });
}

export function useSubmitJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (job: { repo: string; task: string; workflow: JobWorkflow; branch?: string; setupCommand?: string; maxIterations?: number }) =>
      post<Job>("/api/factory/jobs", job),
    onSuccess: (job) => {
      toast.success(`Trabajo encolado en la rama ${job.branch}.`);
      qc.invalidateQueries({ queryKey: keys.jobs });
    },
    onError: fail,
  });
}

export function useSaveSubscription() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Subscription) => put<Subscription>("/api/ledger/subscriptions", s),
    onSuccess: (s) => {
      toast.success(`Suscripción ${s.plan} guardada.`);
      qc.invalidateQueries({ queryKey: keys.ledger });
    },
    onError: fail,
  });
}

export function useRemoveSubscription() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => del(`/api/ledger/subscriptions/${id}`),
    onSuccess: () => {
      toast.success("Suscripción eliminada.");
      qc.invalidateQueries({ queryKey: keys.ledger });
    },
    onError: fail,
  });
}

export function useSaveBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agent, budget }: { agent: string; budget: Budget }) => put<Budget>(`/api/ledger/budgets/${agent}`, budget),
    onSuccess: (_, { agent }) => {
      toast.success(`Presupuesto de ${agent} guardado.`);
      qc.invalidateQueries({ queryKey: keys.budgets });
      qc.invalidateQueries({ queryKey: keys.ledger });
    },
    onError: fail,
  });
}

export const useBots = () => useQuery({ queryKey: keys.bots, queryFn: () => api<Bot[]>("/api/bots"), refetchInterval: 30_000 });
export const useBotProfile = (name: string) => useQuery({ queryKey: keys.bot(name), queryFn: () => api<BotProfile>(`/api/bots/${name}`) });
/** Polls so routine results show up on their own; paused mid-turn so the live reply isn't shown twice. */
export const useBotMessages = (name: string, { poll = true } = {}) =>
  useQuery({
    queryKey: keys.messages(name),
    queryFn: () => api<ChatMessage[]>(`/api/bots/${name}/messages`),
    refetchInterval: poll ? 30_000 : false,
  });
export const useRoutines = (name: string) =>
  useQuery({ queryKey: keys.routines(name), queryFn: () => api<Routine[]>(`/api/bots/${name}/routines`) });
export const useRoutineRuns = (name: string, id: string, enabled: boolean) =>
  useQuery({ queryKey: keys.routineRuns(name, id), queryFn: () => api<RoutineRun[]>(`/api/bots/${name}/routines/${id}/runs`), enabled });
export const useGroups = () => useQuery({ queryKey: keys.groups, queryFn: () => api<Group[]>("/api/groups") });
export const useGroupMessages = (id: string) =>
  useQuery({ queryKey: keys.groupMessages(id), queryFn: () => api<GroupMessage[]>(`/api/groups/${id}/messages`) });

export type BotPatch = Partial<{ description: string; domains: string[]; instructions: string; color: string; avatar: string; model: { provider: string; default: string }; computer: Agent["computer"] }>;

export function useUpdateBot(name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: BotPatch) => patch<Agent>(`/api/bots/${name}`, p),
    onSuccess: (_, p) => {
      const onlyLook = Object.keys(p).every((k) => k === "avatar" || k === "color");
      if ("computer" in p) toast.success(`${name} se cambia de computadora en cuanto termine lo que esté haciendo.`);
      else if (!onlyLook) toast.success(`${name} actualizado. Lo aplica desde su siguiente mensaje.`);
      qc.invalidateQueries({ queryKey: keys.bots });
      qc.invalidateQueries({ queryKey: keys.bot(name) });
    },
    onError: fail,
  });
}

export type RoutineInput = { name: string; prompt: string; schedule: string; timezone?: string };

export function useRoutineMutations(name: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.routines(name) });
  return {
    create: useMutation({
      mutationFn: (r: RoutineInput) => post<Routine>(`/api/bots/${name}/routines`, r),
      onSuccess: (r) => (toast.success(`Rutina "${r.name}" creada.`), refresh()),
      onError: fail,
    }),
    action: useMutation({
      mutationFn: ({ id, action }: { id: string; action: "pause" | "resume" | "run" }) => post(`/api/bots/${name}/routines/${id}/${action}`),
      onSuccess: (_, { action }) => {
        if (action === "run") toast.success("Corre en el siguiente tick del scheduler. El resultado aparece en su historial.");
        refresh();
      },
      onError: fail,
    }),
    remove: useMutation({
      mutationFn: (id: string) => del(`/api/bots/${name}/routines/${id}`),
      onSuccess: () => (toast.success("Rutina eliminada."), refresh()),
      onError: fail,
    }),
  };
}

export const useConnections = (name: string) =>
  useQuery({ queryKey: keys.connections(name), queryFn: () => api<Connection[]>(`/api/bots/${name}/connections`) });

export const useConnectionCatalog = (enabled: boolean) =>
  useQuery({ queryKey: keys.catalog, queryFn: () => api<CatalogEntry[]>("/api/connections/catalog"), enabled, staleTime: 10 * 60_000 });

export function useConnectionMutations(name: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.connections(name) });
  return {
    add: useMutation({
      mutationFn: (c: { name: string; url: string; auth: "oauth" | "none" }) => post<Connection>(`/api/bots/${name}/connections`, c),
      onSuccess: refresh,
      onError: fail,
    }),
    connect: useMutation({
      mutationFn: (server: string) => post<ConnectionFlow>(`/api/bots/${name}/connections/${server}/connect`),
      onError: fail,
    }),
    remove: useMutation({
      mutationFn: (server: string) => del(`/api/bots/${name}/connections/${server}`),
      onSuccess: () => (toast.success("Conexión quitada; sus tokens se borraron."), refresh()),
      onError: fail,
    }),
    flow: (flowId: string) => api<ConnectionFlow>(`/api/bots/${name}/connections/flows/${flowId}`),
    refresh,
  };
}

export const useEvalCases = (name: string) =>
  useQuery({ queryKey: keys.evalCases(name), queryFn: () => api<EvalCase[]>(`/api/bots/${name}/evals/cases`) });

/** Polls while a run is in progress; a run takes a few minutes. */
export const useEvalRuns = (name: string) =>
  useQuery({
    queryKey: keys.evalRuns(name),
    queryFn: () => api<EvalRun[]>(`/api/bots/${name}/evals/runs`),
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 4_000 : false),
  });

export function useEvalMutations(name: string) {
  const qc = useQueryClient();
  return {
    start: useMutation({
      mutationFn: (only?: string[]) => post<EvalRun>(`/api/bots/${name}/evals/runs`, { only }),
      onSuccess: () => (toast.success(`Evals de ${name} corriendo en un clon desechable. Tardan unos minutos.`), qc.invalidateQueries({ queryKey: keys.evalRuns(name) })),
      onError: fail,
    }),
    removeCase: useMutation({
      mutationFn: (id: string) => del(`/api/bots/${name}/evals/cases/${id}`),
      onSuccess: () => qc.invalidateQueries({ queryKey: keys.evalCases(name) }),
      onError: fail,
    }),
  };
}

export const useTriggers = (name: string) =>
  useQuery({ queryKey: keys.triggers(name), queryFn: () => api<Trigger[]>(`/api/bots/${name}/triggers`) });

export function useTriggerMutations(name: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.triggers(name) });
  return {
    create: useMutation({
      mutationFn: (t: TriggerInput) => post<Trigger>(`/api/bots/${name}/triggers`, t),
      onSuccess: (t) => (toast.success(`Trigger "${t.name}" creado. Copia su URL y su secreto.`), refresh()),
      onError: fail,
    }),
    toggle: useMutation({
      mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => patch<Trigger>(`/api/bots/${name}/triggers/${id}`, { enabled }),
      onSuccess: refresh,
      onError: fail,
    }),
    test: useMutation({
      mutationFn: (id: string) => post(`/api/bots/${name}/triggers/${id}/test`, { payload: { prueba: true, mensaje: "Evento de prueba desde el dashboard" } }),
      onSuccess: () => toast.success(`Evento enviado. ${name} lo procesa en unos segundos; si amerita, contesta en el chat.`),
      onError: fail,
    }),
    remove: useMutation({
      mutationFn: (id: string) => del(`/api/bots/${name}/triggers/${id}`),
      onSuccess: () => (toast.success("Trigger eliminado; su URL ya no funciona."), refresh()),
      onError: fail,
    }),
  };
}

export function useGroupMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.groups });
  return {
    create: useMutation({
      mutationFn: (g: { name: string; members: string[] }) => post<Group>("/api/groups", g),
      onSuccess: refresh,
      onError: fail,
    }),
    update: useMutation({
      mutationFn: ({ id, ...g }: { id: string; name?: string; members?: string[] }) => patch<Group>(`/api/groups/${id}`, g),
      onSuccess: (g) => (toast.success(`Grupo "${g.name}" guardado.`), refresh()),
      onError: fail,
    }),
    remove: useMutation({
      mutationFn: (id: string) => del(`/api/groups/${id}`),
      onSuccess: () => (toast.success("Grupo eliminado."), refresh()),
      onError: fail,
    }),
  };
}

/** Polled so the panel notices when the bot's first computer_use call brings the screen up, or Hermes stops it idle. */
export const useScreen = (name: string, enabled = true) =>
  useQuery({ queryKey: keys.screen(name), queryFn: () => api<ScreenStatus>(`/api/bots/${name}/screen`), refetchInterval: 4_000, enabled });

export function useScreenMutations(name: string) {
  const qc = useQueryClient();
  const action = (path: "takeover" | "handback") => ({
    mutationFn: () => post<ScreenStatus>(`/api/bots/${name}/screen/${path}`),
    onSuccess: (status: ScreenStatus) => qc.setQueryData(keys.screen(name), status),
    onError: fail,
  });
  return { takeOver: useMutation(action("takeover")), handBack: useMutation(action("handback")) };
}

export const useBotFiles = (name: string) => useQuery({ queryKey: keys.files(name), queryFn: () => api<BotFile[]>(`/api/bots/${name}/files`) });

export const usePendingApprovals = (name: string) =>
  useQuery({ queryKey: keys.approvals(name), queryFn: () => api<PendingApproval[]>(`/api/bots/${name}/approvals`), refetchInterval: 5_000 });

export const useAllowlist = (name: string) => useQuery({ queryKey: keys.allowlist(name), queryFn: () => api<string[]>(`/api/bots/${name}/allowlist`) });

export function useRevokeAllowed(name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pattern: string) => api<string[]>(`/api/bots/${name}/allowlist?pattern=${encodeURIComponent(pattern)}`, { method: "DELETE" }),
    onSuccess: (left) => qc.setQueryData(keys.allowlist(name), left),
    onError: fail,
  });
}
