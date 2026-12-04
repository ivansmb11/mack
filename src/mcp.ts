import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AVATAR_IDS } from "./dsa/avatars.js";
import { apiClient, loadMackEnv } from "./api-client.js";

loadMackEnv();
const api = apiClient();

const asText = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

const server = new McpServer({ name: "mack", version: "0.1.0" });

const dispatchShape = {
  task: z.string().describe("Tarea completa y autocontenida para el DSA"),
  agent: z.string().optional().describe("Nombre del DSA; omítelo para que Matrix enrute por dominio"),
  context: z.string().optional().describe("Contexto extra (preferencias del usuario, datos previos)"),
};

server.registerTool(
  "dsa_list",
  { description: "Lista los agentes (Mack + DSAs) y las plantillas de DSA disponibles." },
  async () => asText({ agents: await api("GET", "/api/agents"), templates: await api("GET", "/api/templates") }),
);

server.registerTool(
  "dsa_create",
  {
    description:
      "Crea un Domain Specific Agent nuevo: perfil Hermes aislado con su SOUL, modelo, skill packs, API server y presupuesto. " +
      "Usa la skill mack-dsa para redactar el spec antes de llamar esto.",
    inputSchema: {
      spec: z.object({
        name: z.string(),
        description: z.string(),
        domains: z.array(z.string()),
        model: z.object({ provider: z.string(), default: z.string() }),
        packs: z.array(z.string()).optional(),
        disabledToolsets: z
          .array(z.string())
          .optional()
          .describe("Toolsets de Hermes que el DSA no puede usar (web, browser, terminal, file, code_execution, delegation, cronjob…). Todo lo demás viene encendido"),
        budget: z.object({ monthlyTokens: z.number().optional(), monthlyUsd: z.number().optional() }).optional(),
        soul: z.string(),
        computer: z
          .enum(["mac", "sandbox"])
          .optional()
          .describe("Dónde corren su terminal, archivos y navegador. Default sandbox: su propio contenedor. mac lo elige solo Iván desde el dashboard; con tu token se rechaza"),
        avatar: z
          .enum(AVATAR_IDS)
          .optional()
          .describe("Forma del avatar. Usa la que Iván eligió; si no eligió, omítelo y Mack recomienda una según los dominios"),
        color: z.string().optional().describe("Color #rrggbb del avatar. Igual que avatar: el de Iván, o se omite"),
      }),
    },
  },
  async ({ spec }) => asText(await api("POST", "/api/agents", spec)),
);

server.registerTool(
  "dsa_instantiate_template",
  {
    description: "Crea un DSA a partir de una plantilla existente, opcionalmente con otro nombre o modelo.",
    inputSchema: { template: z.string(), overrides: z.record(z.string(), z.unknown()).optional() },
  },
  async ({ template, overrides }) => asText(await api("POST", `/api/templates/${template}/instantiate`, overrides ?? {})),
);

server.registerTool(
  "matrix_route",
  { description: "Pregunta a Matrix qué DSA atendería una tarea, sin ejecutarla.", inputSchema: { task: z.string() } },
  async ({ task }) => asText(await api("POST", "/api/matrix/route", { task })),
);

server.registerTool(
  "matrix_dispatch",
  { description: "Envía una tarea a un DSA vía Matrix (revisa presupuesto y registra tokens).", inputSchema: dispatchShape },
  async (req) => asText(await api("POST", "/api/matrix/dispatch", req)),
);

server.registerTool(
  "matrix_fanout",
  {
    description: "Envía varias tareas independientes a DSAs en paralelo y regresa todos los resultados.",
    inputSchema: { tasks: z.array(z.object(dispatchShape)).min(1) },
  },
  async ({ tasks }) => asText(await api("POST", "/api/matrix/fanout", tasks)),
);

server.registerTool(
  "matrix_health",
  { description: "Estado (arriba/abajo) del API server de cada agente." },
  async () => asText(await api("GET", "/api/agents/health")),
);

server.registerTool(
  "checkin_digest",
  {
    description:
      "Hechos para el check-in de Mack desde `since` (por defecto, las últimas 24 h): bots caídos, presupuestos arriba del 80 %, " +
      "resultados y fallas de rutinas de cada bot, trabajos del Factory terminados y en cola, y suscripciones que renuevan en 3 días o menos.",
    inputSchema: { since: z.string().optional().describe("Fecha ISO 8601; omítela para las últimas 24 h") },
  },
  async ({ since }) => asText(await api("GET", `/api/checkin${since ? `?since=${encodeURIComponent(since)}` : ""}`)),
);

server.registerTool(
  "trigger_create",
  {
    description:
      "Crea un trigger que despierta a un bot cuando llega un evento de fuera (webhook genérico o GitHub). " +
      "Regresa la URL y el secreto que hay que configurar en el servicio que manda los eventos.",
    inputSchema: {
      agent: z.string().describe("Bot que despierta"),
      name: z.string().describe("Nombre corto, p. ej. 'PRs de mack'"),
      kind: z.enum(["webhook", "github"]).describe("github verifica la firma X-Hub-Signature-256; webhook pide Authorization: Bearer <secreto>"),
      instructions: z.string().describe("Qué hace el bot con los eventos y cuándo avisarle a Iván"),
      githubEvents: z.array(z.string()).optional().describe("Solo kind=github: eventos aceptados, p. ej. ['pull_request','issues']; vacío = todos"),
    },
  },
  async ({ agent, ...input }) => asText(await api("POST", `/api/bots/${agent}/triggers`, input)),
);

server.registerTool(
  "trigger_list",
  { description: "Triggers de un bot con su URL, secreto, estado y última vez que se dispararon.", inputSchema: { agent: z.string() } },
  async ({ agent }) => asText(await api("GET", `/api/bots/${agent}/triggers`)),
);

server.registerTool(
  "trigger_update",
  {
    description: "Pausa, reactiva o edita un trigger.",
    inputSchema: {
      agent: z.string(),
      id: z.string(),
      enabled: z.boolean().optional(),
      name: z.string().optional(),
      instructions: z.string().optional(),
      githubEvents: z.array(z.string()).optional(),
    },
  },
  async ({ agent, id, ...patch }) => asText(await api("PATCH", `/api/bots/${agent}/triggers/${id}`, patch)),
);

server.registerTool(
  "trigger_delete",
  { description: "Borra un trigger; su URL deja de funcionar.", inputSchema: { agent: z.string(), id: z.string() } },
  async ({ agent, id }) => asText(await api("DELETE", `/api/bots/${agent}/triggers/${id}`)),
);

server.registerTool(
  "trigger_test",
  {
    description: "Manda un evento de prueba por el trigger; el bot lo procesa como uno real tras unos segundos y su respuesta sale en su chat.",
    inputSchema: { agent: z.string(), id: z.string(), payload: z.unknown().describe("Cuerpo JSON del evento de prueba"), eventName: z.string().optional() },
  },
  async ({ agent, id, payload, eventName }) => asText(await api("POST", `/api/bots/${agent}/triggers/${id}/test`, { payload, eventName })),
);

server.registerTool(
  "connection_catalog",
  { description: "Servicios MCP remotos que se pueden conectar a un bot (Linear, Notion, Atlassian, Asana, Figma, GitLab…), con su URL y tipo de auth." },
  async () => asText(await api("GET", "/api/connections/catalog")),
);

server.registerTool(
  "connection_list",
  { description: "Conexiones MCP de un bot y si ya están autorizadas.", inputSchema: { agent: z.string() } },
  async ({ agent }) => asText(await api("GET", `/api/bots/${agent}/connections`)),
);

server.registerTool(
  "connection_add",
  {
    description: "Agrega un servidor MCP remoto a un bot. Con auth=oauth después hay que llamar connection_connect para que Iván dé permiso.",
    inputSchema: {
      agent: z.string(),
      name: z.string().describe("kebab-case, p. ej. linear"),
      url: z.string().describe("URL https del servidor MCP (del catálogo o la que dé Iván)"),
      auth: z.enum(["oauth", "none"]).default("oauth"),
    },
  },
  async ({ agent, ...input }) => asText(await api("POST", `/api/bots/${agent}/connections`, input)),
);

server.registerTool(
  "connection_connect",
  {
    description:
      "Inicia el permiso OAuth de una conexión y regresa authorizationUrl: dale ese link a Iván para que lo abra y apruebe. " +
      "Cuando aprueba, Mack recarga a los bots solo. Revisa con connection_list que quedó connected.",
    inputSchema: { agent: z.string(), name: z.string() },
  },
  async ({ agent, name }) => asText(await api("POST", `/api/bots/${agent}/connections/${name}/connect`)),
);

server.registerTool(
  "connection_remove",
  { description: "Quita una conexión de un bot y borra sus tokens.", inputSchema: { agent: z.string(), name: z.string() } },
  async ({ agent, name }) => asText(await api("DELETE", `/api/bots/${agent}/connections/${name}`)),
);

server.registerTool(
  "dsa_set_computer",
  {
    description:
      "Mueve la terminal, archivos y navegador de un bot a su propio contenedor (sandbox). Pasarlo a la Mac de Iván (mac) " +
      "solo lo puede hacer Iván desde el perfil del bot. El cambio aplica cuando Hermes esté libre; ningún turno se interrumpe.",
    inputSchema: { agent: z.string(), computer: z.enum(["mac", "sandbox"]) },
  },
  async ({ agent, computer }) => asText(await api("PATCH", `/api/bots/${agent}`, { computer })),
);

const checkShape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("silent") }),
  z.object({ type: z.literal("not_silent") }),
  z.object({ type: z.literal("contains"), text: z.string() }),
  z.object({ type: z.literal("not_contains"), text: z.string() }),
  z.object({ type: z.literal("rubric"), text: z.string().describe("Criterio en una o dos frases que un modelo barato pueda juzgar") }),
]);

server.registerTool(
  "eval_cases",
  { description: "Casos de evaluación de un bot: los del contrato (todos los DSAs) y los suyos propios.", inputSchema: { agent: z.string() } },
  async ({ agent }) => asText(await api("GET", `/api/bots/${agent}/evals/cases`)),
);

server.registerTool(
  "eval_add_case",
  {
    description:
      "Agrega un caso a las evals de un bot, casi siempre a partir de algo que hizo mal. Usa la skill mack-evals para redactarlo. " +
      "framing chat = Iván le escribe; trigger = llega como eventos de fuera (requiere instructions).",
    inputSchema: {
      agent: z.string(),
      name: z.string(),
      framing: z.enum(["chat", "trigger"]).optional(),
      instructions: z.string().optional(),
      prompt: z.string(),
      checks: z.array(checkShape).min(1),
    },
  },
  async ({ agent, ...input }) => asText(await api("POST", `/api/bots/${agent}/evals/cases`, input)),
);

server.registerTool(
  "eval_remove_case",
  { description: "Quita un caso propio de las evals de un bot (los del contrato no se quitan).", inputSchema: { agent: z.string(), id: z.string() } },
  async ({ agent, id }) => asText(await api("DELETE", `/api/bots/${agent}/evals/cases/${id}`)),
);

server.registerTool(
  "eval_run",
  {
    description:
      "Corre las evals de un bot contra un clon desechable (mismo SOUL, skills y memoria; en su propio contenedor). Tarda unos minutos y gasta tokens del bot. " +
      "Regresa el id de la corrida; consulta el resultado con eval_results.",
    inputSchema: { agent: z.string(), only: z.array(z.string()).optional().describe("Ids de casos; vacío = todos") },
  },
  async ({ agent, only }) => asText(await api("POST", `/api/bots/${agent}/evals/runs`, { only })),
);

server.registerTool(
  "eval_results",
  {
    description: "Resultados de evals de un bot: una corrida por id, o las últimas 10.",
    inputSchema: { agent: z.string(), runId: z.string().optional() },
  },
  async ({ agent, runId }) => asText(await api("GET", runId ? `/api/bots/${agent}/evals/runs/${runId}` : `/api/bots/${agent}/evals/runs`)),
);

server.registerTool(
  "ledger_summary",
  { description: "Gasto del mes: tokens y USD por agente, presupuestos, suscripciones y total." },
  async () => asText(await api("GET", "/api/ledger/summary")),
);

server.registerTool(
  "ledger_upsert_subscription",
  {
    description: "Registra o actualiza una suscripción (p. ej. Claude Max, ChatGPT Plus, OpenRouter).",
    inputSchema: {
      id: z.string().describe("kebab-case, p. ej. claude-max"),
      provider: z.string(),
      plan: z.string(),
      monthlyUsd: z.number(),
      renewsOn: z.string().optional().describe("YYYY-MM-DD"),
      monthlyTokenQuota: z.number().optional(),
      notes: z.string().optional(),
    },
  },
  async (s) => asText(await api("PUT", "/api/ledger/subscriptions", s)),
);

server.registerTool(
  "ledger_set_budget",
  {
    description: "Fija o baja el presupuesto mensual de un agente; subirlo o quitarlo solo lo puede hacer Iván. Matrix rechaza tareas cuando se excede.",
    inputSchema: { agent: z.string(), monthlyTokens: z.number().optional(), monthlyUsd: z.number().optional() },
  },
  async ({ agent, ...budget }) => asText(await api("PUT", `/api/ledger/budgets/${agent}`, budget)),
);

const jobShape = {
  repo: z.string().describe("Ruta absoluta del repo git local (bajo factory.repoRoots, p. ej. ~/repos/...)"),
  task: z.string().describe("Ticket o spec completo y autocontenido; el agente no ve esta conversación"),
  workflow: z.enum(["implement", "implement-review"]).optional().describe("Default implement-review"),
  branch: z.string().optional().describe("Default mack/<job-id>"),
  baseBranch: z.string().optional(),
  model: z.string().optional(),
  maxIterations: z.number().int().optional(),
  setupCommand: z.string().optional().describe("Comando dentro del sandbox antes de empezar, p. ej. 'npm ci'"),
};

server.registerTool(
  "factory_build",
  {
    description:
      "Encola un trabajo en el Factory: un agente Claude Code AFK en un sandbox Docker (Sandcastle) implementa la tarea " +
      "con las skills de Matt Pocock en su propia rama, sin push. Para tickets independientes, llama una vez por ticket.",
    inputSchema: jobShape,
  },
  async (job) => asText(await api("POST", "/api/factory/jobs", job)),
);

server.registerTool(
  "factory_jobs",
  {
    description: "Estado de los trabajos del Factory: uno por id o los más recientes.",
    inputSchema: { id: z.string().optional() },
  },
  async ({ id }) => asText(await api("GET", id ? `/api/factory/jobs/${id}` : "/api/factory/jobs?limit=20")),
);

await server.connect(new StdioServerTransport());
