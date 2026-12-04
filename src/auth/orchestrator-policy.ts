import { createHmac } from "node:crypto";

/**
 * What Mack, the orchestrator bot, may do through its MCP bridge. Mack reads mail, web pages and other bots'
 * output, so a prompt injection could steer it: its token only reaches the routes the bridge uses (src/mcp.ts), and
 * never the moves that would hand a bot Iván's Mac or lift his limits. Those stay with Iván's own token.
 */
export type TokenScope = "owner" | "orchestrator";

/** Derived from MACK_TOKEN so there's no second secret to store; rotating MACK_TOKEN rotates it too. */
export const orchestratorToken = (mackToken: string) => createHmac("sha256", mackToken).update("mack:orchestrator-mcp").digest("hex");

interface PolicyRequest {
  method: string;
  path: string;
  body: unknown;
}

const BOT = "[a-z0-9][a-z0-9-]*";
const ROUTES: [string, RegExp][] = [
  ["GET", /^\/api\/agents$/],
  ["GET", /^\/api\/agents\/health$/],
  ["POST", /^\/api\/agents$/],
  ["GET", /^\/api\/templates$/],
  ["POST", new RegExp(`^/api/templates/${BOT}/instantiate$`)],
  ["POST", /^\/api\/matrix\/(route|dispatch|fanout)$/],
  ["GET", /^\/api\/checkin$/],
  ["GET", new RegExp(`^/api/bots/${BOT}/triggers$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/triggers$`)],
  ["PATCH", new RegExp(`^/api/bots/${BOT}/triggers/[^/]+$`)],
  ["DELETE", new RegExp(`^/api/bots/${BOT}/triggers/[^/]+$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/triggers/[^/]+/test$`)],
  ["GET", /^\/api\/connections\/catalog$/],
  ["GET", new RegExp(`^/api/bots/${BOT}/connections$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/connections$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/connections/[^/]+/connect$`)],
  ["DELETE", new RegExp(`^/api/bots/${BOT}/connections/[^/]+$`)],
  ["PATCH", new RegExp(`^/api/bots/${BOT}$`)],
  ["GET", new RegExp(`^/api/bots/${BOT}/evals/cases$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/evals/cases$`)],
  ["DELETE", new RegExp(`^/api/bots/${BOT}/evals/cases/[^/]+$`)],
  ["GET", new RegExp(`^/api/bots/${BOT}/evals/runs(/[^/]+)?$`)],
  ["POST", new RegExp(`^/api/bots/${BOT}/evals/runs$`)],
  ["GET", /^\/api\/ledger\/summary$/],
  ["PUT", /^\/api\/ledger\/subscriptions$/],
  ["PUT", new RegExp(`^/api/ledger/budgets/${BOT}$`)],
  ["POST", /^\/api\/factory\/jobs$/],
  ["GET", /^\/api\/factory\/jobs(\/[^/]+)?$/],
];

const isCreate = ({ method, path }: PolicyRequest) => method === "POST" && (path === "/api/agents" || path.endsWith("/instantiate"));

/** Why Mack can't make this request, or null when it can. Messages are for Mack, who relays them to Iván. */
export function orchestratorDenial(req: PolicyRequest): string | null {
  if (!ROUTES.some(([method, path]) => method === req.method && path.test(req.path)))
    return `Mack no puede usar ${req.method} ${req.path}; pídele a Iván que lo haga desde el dashboard.`;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.computer === "mac" && (isCreate(req) || req.method === "PATCH"))
    return "Solo Iván puede darle a un bot acceso a su Mac. Pídele que lo cambie en el perfil del bot.";
  if (isCreate(req) && body.mcpServers && Object.keys(body.mcpServers).length)
    return "Mack no puede crear bots con servidores MCP propios (corren comandos en la Mac). Usa connection_add con un servidor remoto.";
  if (isCreate(req) && Array.isArray(body.skillDirs) && body.skillDirs.length)
    return "Mack no puede cargar skills desde carpetas arbitrarias; usa los packs del catálogo.";
  return null;
}
