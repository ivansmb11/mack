import { Inject, Injectable } from "@nestjs/common";
import { DsaService } from "../dsa/dsa.service.js";
import type { Usage } from "../ledger/ledger.schemas.js";
import { type JournalOptions, ThreadsService } from "../threads/threads.service.js";
import type { Origin } from "../threads/turn-text.js";
import { FETCH, type Fetch } from "./fetch.js";
import type { DispatchRequest } from "./matrix.schemas.js";
import { route, type RouteDecision } from "./route.js";

export interface DispatchResult {
  agent: string;
  status: "ok" | "out_of_domain" | "error";
  content: string;
  usage?: Usage;
}

const OUT_OF_DOMAIN = "FUERA_DE_DOMINIO";

function matrixTurn(req: DispatchRequest): string {
  return [
    "Mack te pasa esta tarea; tu respuesta regresa a Mack, que se la resume a Iván.",
    req.context && `Contexto de Mack:\n${req.context}`,
    `Tarea:\n${req.task}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Matrix: routes tasks to DSAs and runs them in each DSA's own thread, enforcing budgets. */
@Injectable()
export class MatrixService {
  constructor(
    private readonly dsas: DsaService,
    @Inject(FETCH) private readonly fetch: Fetch,
    private readonly threads: ThreadsService,
  ) {}

  async route(task: string): Promise<RouteDecision> {
    return route(task, await this.dsas.list());
  }

  /** Runs the task in the DSA's own thread, so it remembers past tasks from Mack alongside its chat with Iván. */
  async dispatch(
    req: DispatchRequest,
    source = "matrix",
    origin: Origin = { kind: "matrix", label: "Tarea de Mack" },
    journal: JournalOptions = {},
  ): Promise<DispatchResult> {
    const name = req.agent ?? (await this.route(req.task)).agent;
    if (!name) return { agent: "", status: "out_of_domain", content: "Ningún DSA cubre esta tarea." };
    const agent = await this.dsas.get(name);
    if (!agent) return { agent: name, status: "error", content: `DSA "${name}" no existe.` };

    const body = origin.kind === "matrix" ? matrixTurn(req) : [req.context, req.task].filter(Boolean).join("\n\n");
    const turn = await this.threads.background(agent.name, origin, body, source, journal);
    if (turn.status === "error") return { agent: agent.name, status: "error", content: turn.content };
    return {
      agent: agent.name,
      status: turn.content.trimStart().startsWith(OUT_OF_DOMAIN) ? "out_of_domain" : "ok",
      content: turn.content,
      usage: turn.usage,
    };
  }

  async fanout(requests: DispatchRequest[]): Promise<DispatchResult[]> {
    const settled = await Promise.allSettled(requests.map((r) => this.dispatch(r)));
    return settled.map((s, i) =>
      s.status === "fulfilled"
        ? s.value
        : { agent: requests[i].agent ?? "", status: "error", content: String(s.reason?.message ?? s.reason) },
    );
  }

  async health(): Promise<{ agent: string; up: boolean }[]> {
    const agents = await this.dsas.list();
    return Promise.all(
      agents.map(async (a) => {
        const up = await this.fetch(`${this.dsas.baseUrl(a.name)}/models`, {
          headers: { authorization: `Bearer ${this.dsas.apiKey(a.name)}` },
          signal: AbortSignal.timeout(3_000),
        })
          .then((r) => r.ok)
          .catch(() => false);
        return { agent: a.name, up };
      }),
    );
  }
}
