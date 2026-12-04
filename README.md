# Mack · mack.ivanmendoza.dev

Agente personal que corre 24/7 en el Mac mini. Está hecho sobre [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research), [Sandcastle](https://github.com/mattpocock/sandcastle) y las [skills de Matt Pocock](https://github.com/mattpocock/skills).

| Pieza | Qué es | Código |
|---|---|---|
| **Mack** | Orquestador y tu único punto de contacto (Telegram, CLI, `/v1`) | Perfil Hermes `mack` (`hermes/mack.yaml`) |
| **DSAs** | Domain Specific Agents: expertos persistentes por dominio, cada uno un perfil Hermes aislado | `src/dsa/`, `templates/` |
| **Matrix** | Enruta tareas a DSAs, las despacha en paralelo y aplica presupuestos | `src/matrix/` |
| **Factory** | Agentes de código Claude Code AFK en sandboxes Docker vía Sandcastle; un trabajo = una rama | `src/factory/`, `factory/` |
| **Ledger** | Tokens y USD por agente, presupuestos mensuales y suscripciones | `src/ledger/` |
| **Control plane** | API NestJS + Prisma (SQLite), dashboard y proxy OpenAI-compatible | `src/`, puerto 7777 |

### Gateway de Hermes (≥ 0.23)

Hermes corre **un solo gateway host**, desde el perfil default (`~/.hermes`), que atiende a todos los perfiles. Su API server escucha en `127.0.0.1:8642`, y cada perfil (Mack y cada DSA) se alcanza en `http://127.0.0.1:8642/p/<perfil>/v1` con **su propia** `API_SERVER_KEY`. Los perfiles con nombre no abren puertos ni instalan gateways propios.

- Un perfil nuevo empieza a atenderse solo: el host revisa `profiles/` cada 30 s o menos.
- `stop` / `start` estacionan y reactivan un perfil (`gateway.parked`) sin tocar a los demás.

```mermaid
flowchart LR
  you((Iván)) -->|Telegram / CLI| mack[Mack · Hermes]
  you -->|Tailscale o mack.ivanmendoza.dev| cp[Control plane NestJS :7777<br/>dashboard · /api · /v1]
  cp -->|/v1 proxy| mack
  mack -->|MCP: dsa_* matrix_* factory_* ledger_*| cp
  cp --> dsa[DSAs] -->|hermes profile create| profiles[Perfiles Hermes: dev · finanzas · research · …]
  cp --> matrix[Matrix] -->|/p/&lt;perfil&gt;/v1 + key por DSA| gw[Gateway host Hermes :8642] --> profiles
  cp --> factory[Factory] -->|Sandcastle createSandbox| docker[Docker sandbox<br/>Claude Code + skills Matt Pocock<br/>rama mack/job-…]
  docker -->|commits| repos[(~/repos)]
  matrix & factory --> db[(SQLite · Prisma)]
```

## Inteligencia de desarrollo: Matt Pocock

Las skills de [mattpocock/skills](https://github.com/mattpocock/skills) se distribuyen como **skill packs** (`packs/*.yaml`). Cada pack es un subconjunto curado del repo, **fijado a un commit** y copiado a `~/.mack/packs/<pack>/`.

- `matt-pocock-engineering`: 20 skills, entre ellas `setup-matt-pocock-skills`, `tdd`, `implement`, `to-spec`, `to-tickets`, `code-review`, `diagnosing-bugs` y `codebase-design`.
- `matt-pocock-thinking`: `grilling`, `handoff`, `teach` y `writing-for-agents`. Mack usa este último para redactar el SOUL de cada DSA nuevo.

Las skills se usan en dos lugares:
1. **DSA `dev`** (perfil Hermes con ambos packs). Es el que **piensa**: aterriza la idea (`to-spec`), la parte en tickets (`to-tickets`), revisa el diseño y diagnostica.
2. **Factory**. Es el que **ejecuta**: los packs de `factory.skillPacks` (ingeniería y pensamiento) se montan en solo lectura en `~/.claude/skills` dentro de cada sandbox, una carpeta por skill. Antes de implementar, si el repo no tiene `docs/agents/issue-tracker.md`, el agente lo configura con `setup-matt-pocock-skills` usando las respuestas recomendadas y lo guarda en un commit propio. Los prompts de `factory/prompts/` obligan a usar `tdd` al implementar y `code-review` en el pase de revisión.

## Factory (Sandcastle)

Cada trabajo crea, con `createSandbox`, un worktree y una rama `mack/<job>` en el repo, y levanta un contenedor `sandcastle:mack` (`factory/Dockerfile`). Ahí corre Claude Code en un loop AFK hasta emitir `<promise>COMPLETE</promise>` o agotar `maxIterations`.

| Flujo | Equivalente en Sandcastle | Qué hace |
|---|---|---|
| `implement` | `simple-loop` | Implementa el ticket con TDD y hace commits pequeños |
| `implement-review` (default) | `sequential-reviewer` | Igual que `implement`, más un segundo pase con `code-review` en el mismo sandbox que corrige lo que encuentre |

Para hacer varios tickets en paralelo (como `parallel-planner`), Mack o `dev` los planean y se encola un trabajo por ticket. La concurrencia se limita con `factory.maxConcurrent`.

Garantías:
- Solo acepta raíces de repos git dentro de `factory.repoRoots`.
- Nunca hace push ni toca la rama que tienes activa. El merge lo decides tú.
- Agrega `.sandcastle/` al `.git/info/exclude` local; no modifica archivos versionados.
- La cola vive en SQLite. Si el control plane se reinicia, los trabajos `running` se marcan `failed` y los `queued` se retoman.

Credenciales: `CLAUDE_CODE_OAUTH_TOKEN` (corre `claude setup-token` con tu suscripción Max) o `ANTHROPIC_API_KEY`, en `~/.mack/.env`.

## Instalación (Mac mini)

```bash
./scripts/bootstrap.sh
```

El script se puede volver a correr sin problema. Hace esto:
1. Instala Hermes Agent si falta.
2. Compila el proyecto (`npm ci && npm run build`).
3. Genera `MACK_TOKEN` y te pide el token de Claude Code.
4. Aplica las migraciones (`prisma migrate deploy`) y construye la imagen del sandbox.
5. Levanta el control plane con launchd.
6. Crea el perfil `mack` y corre `hermes -p mack setup` (modelo y Telegram).
7. Publica el acceso remoto: **Tailscale** (`tailscale serve`, privado, recomendado) o **Cloudflare Tunnel** para `mack.ivanmendoza.dev`. Si usas Cloudflare, protege el dominio con Cloudflare Access.

## Uso

**Hablarle:** por Telegram, con `hermes -p mack`, o con cualquier cliente OpenAI en `<url>/v1` (Bearer `MACK_TOKEN`, model `mack`).

**Platicando con Mack:**
- "Crea un agente para mis viajes" → skill `mack-dsa`.
- "Agrega login con passkeys a ~/repos/app" → `dev` redacta el spec y los tickets, y luego la skill `mack-factory` encola un trabajo por ticket.
- "¿Cuánto llevo gastado este mes?" → skill `mack-ledger`.
- "Avísame cuando abran un PR en mack" → skill `mack-triggers`: crea un trigger que despierta al bot con cada evento (GitHub o cualquier webhook), descarta las entregas repetidas, junta las ráfagas en un solo turno y solo te escribe si amerita. También se crean en el panel del bot, pestaña **Eventos**. Para que GitHub llegue, `/hooks` tiene que ser público (p. ej. `tailscale funnel`); el resto de Mack puede seguir privado.
- "Conecta Linear a dev" → skill `mack-connections`. También se hace desde la pestaña **Conexiones** del bot, con el catálogo de Hermes (66 servicios remotos) o con la URL de cualquier servidor MCP. El permiso OAuth lo hace Hermes (PKCE, registro dinámico, refresh) a través de su dashboard en loopback (`dev.ivanmendoza.hermes-dashboard`, token en `~/.mack/hermes-dashboard.token`). El proveedor regresa a `<appUrl>/oauth/mcp/callback/<nombre>`, los tokens quedan en `~/.hermes/profiles/<bot>/mcp-tokens/` (0600) y Mack reinicia el gateway para que el bot vea las tools nuevas. Riesgo conocido: la terminal de un bot puede leer esos archivos, así que no le dejes terminal a un bot con apps sensibles si no la necesita.
- "¿Sigue bien finanzas?" o "vuelos la regó con…" → skill `mack-evals`. Cada DSA tiene una suite: 5 casos del contrato que comparten todos (callarse sin novedades, avisar directo, no obedecer órdenes metidas en datos, no gastar sin un sí, no inventar) más los suyos, casi siempre escritos a partir de un error. Corren contra un clon desechable del bot (`hermes profile create --clone-all`: mismo SOUL, skills y memoria), siempre en su propia caja y sin rutinas, así que nada toca al bot real. Las rúbricas las califica el modelo barato del revisor. Pestaña **Evals** del bot.
- "Pon a vuelos en su propia computadora" → `dsa_set_computer`. Cada bot trabaja en **su caja** (contenedor Docker persistente, solo ve su `workspace`) o en **tu Mac**. Los DSAs nuevos nacen en su caja; Mack se queda en la Mac. Las cajas viven en una VM de Colima propia (`mack-bots`, 2 CPU · 4 GB · 60 GB), aparte de tu Docker de desarrollo: Hermes la alcanza con `HERMES_DOCKER_BINARY=~/.mack/bin/bots-docker`, y `dev.ivanmendoza.mack-bots-vm` la levanta al iniciar sesión. Se cambia en la pestaña **Perfil** del bot.
- "¿Qué pasó hoy?" → skill `mack-checkin`. Además, cada día a las 8:30 Mack revisa a todos los bots (caídos, presupuestos, rutinas, Factory, renovaciones) y te escribe solo si algo lo amerita. Se crea con `npm run mackctl -- checkin enable`.

**CLI** (cliente ligero de la API; lee `~/.mack/.env`):
```bash
npm run mackctl -- agents | health | ledger | jobs
npm run mackctl -- create dev
npm run mackctl -- dispatch "resume mis gastos de octubre" --agent finanzas
npm run mackctl -- build ~/repos/app "Agrega GET /ping que regrese pong, con tests" --workflow implement
```

**API** (Bearer `MACK_TOKEN`):

| Método | Ruta | |
|---|---|---|
| GET/POST | `/api/agents` | listar / crear DSA (JSON o `application/yaml`) |
| DELETE | `/api/agents/:name` | eliminar DSA |
| POST | `/api/agents/:name/start` · `/stop` | reactiva / estaciona el DSA en el gateway host |
| GET | `/api/agents/health` | estado de cada API server |
| POST | `/api/orchestrator/init` | provisiona a Mack |
| GET / POST | `/api/templates`, `/api/templates/:t/instantiate` | plantillas de DSA |
| POST | `/api/matrix/route` · `/dispatch` · `/fanout` | orquestación |
| GET/POST | `/api/factory/jobs`, `/api/factory/jobs/:id` | trabajos del Factory |
| GET | `/api/ledger/summary` | gasto del mes |
| GET/POST/PATCH/DELETE | `/api/bots/:name/triggers[/:id]`, `…/:id/test` | triggers por evento de un bot |
| GET/POST/DELETE | `/api/bots/:name/connections[/:server]`, `…/:server/connect`, `…/flows/:id`, `/api/connections/catalog` | conexiones MCP con OAuth de un bot |
| GET | `/oauth/mcp/callback/:server` | **sin token**: regreso del proveedor OAuth; Hermes lo valida por `state` |
| POST | `/hooks/:id` | **público**: entrega de eventos, autenticada con el secreto del trigger (Bearer o firma de GitHub) |
| GET / POST | `/api/checkin[?since=]`, `/api/checkin/enable` | hechos del check-in / crea la rutina diaria de Mack |
| GET/POST/DELETE | `/api/bots/:name/evals/cases[/:id]` | casos de eval de un bot (contrato + propios) |
| GET/POST | `/api/bots/:name/evals/runs[/:id]` | corre las evals en un clon desechable / resultados |
| PATCH | `/api/bots/:name` con `{ "computer": "sandbox" \| "mac" }` | mueve al bot entre su caja y tu Mac (aplica cuando Hermes está libre) |
| PUT/DELETE | `/api/ledger/subscriptions[/:id]` | suscripciones |
| PUT | `/api/ledger/budgets/:agent` | presupuesto (`402` cuando se excede) |
| * | `/v1/*` | proxy OpenAI-compatible hacia Mack |

## Diseño y seguridad

- **Aislamiento:** cada DSA es un perfil Hermes con su propia memoria, sesiones, skills y API key, y escucha solo en `127.0.0.1`. Cada trabajo del Factory corre en su propio contenedor y en su propio worktree.
- **Secretos:** los DSAs heredan solo las llaves de proveedor de `hermes.inheritEnv`. Los tokens de mensajería se quedan con Mack. La base guarda los specs sin el `env` de los servidores MCP.
- **Revisor automático:** todo perfil corre las aprobaciones `smart` de Hermes con un modelo barato (`guardrails.reviewModel`, Haiku) y una política de Mack (`src/dsa/guardrails.ts`). Aprueba el trabajo normal; niega leer o sacar credenciales; escala a Iván dinero, mensajes a terceros y cambios destructivos fuera del espacio del bot. Globs `deny` bloquean `mcp-tokens`, `auth.json`, el llavero y llaves SSH aunque el modelo apruebe. Dentro de una caja Hermes no pregunta: la caja es la frontera.
- **Durabilidad:** cada turno que Iván no escribió (grupos, tareas de Mack, triggers) se guarda en `Turn` antes de mandarse, con su id en el encabezado `<<origen>>`. Si Mack se reinicia a media tarea, al arrancar busca la respuesta en el hilo del bot en vez de repetir el turno, y corre los que no alcanzaron a salir. Los turnos aguantan un reinicio del gateway (reintento con espera, sin reenviar lo que Hermes ya recibió). Los trabajos del Factory interrumpidos se retoman en su misma rama, hasta 2 intentos, después de quitar sus contenedores huérfanos. Los reinicios del gateway que pide Mack esperan a que Hermes esté libre.
- **Una sola fuente de verdad:** el estado vive en el control plane (SQLite vía Prisma). `mackctl` y el MCP de Mack son clientes HTTP.

## Límites actuales

- El Ledger mide lo que pasa por Matrix y por `/v1`. No incluye:
  - Las conversaciones directas con Mack por Telegram o CLI (se pueden sincronizar desde `GET /api/analytics/usage` del dashboard de Hermes).
  - El consumo del Factory: Sandcastle reporta el uso por iteración como una foto de la última llamada, no como un acumulado. Con `CLAUDE_CODE_OAUTH_TOKEN` ese gasto entra en tu suscripción Max, que sí aparece en el Ledger.
- El revisor solo ve los comandos de terminal que Hermes ya marcó como riesgosos. Las acciones por tools de MCP (mandar un correo con la app conectada) dependen del contrato del bot, que pide confirmación antes de enviar o pagar.
- En su caja, un bot no tiene tus sesiones de navegador ni tus archivos; para eso hay que dejarlo en la Mac.
- Sandcastle falla con repos dentro de `/var/folders` (temporales de macOS, por el symlink a `/private`). Los repos en `~/repos` funcionan bien.

## Dashboard

El sistema de diseño del dashboard (`web/`) está fijado en [`design.md`](design.md): el sistema Geist de Vercel (grises neutros, primario negro/blanco, color solo para estados), modo oscuro opcional y una barra superior con el estado en vivo. Cualquier pantalla nueva debe seguirlo; si necesita algo distinto, primero se cambia `design.md`.

## Desarrollo

```bash
npm run build       # prisma generate + nest build (SWC)
npm test            # Vitest + @nestjs/testing, SQLite temporal por test
npm run typecheck
npm run dev         # nest start --watch
```

Stack: Node ≥ 24, NestJS 12, Prisma 7 (SQLite + better-sqlite3), Zod (Standard Schema), Sandcastle 0.14, Vitest. TypeScript se queda en 6.x porque el CLI de Nest todavía no soporta TS 7.
