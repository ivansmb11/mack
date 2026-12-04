import { Box, Check, ChevronDown, Copy, Eye, EyeOff, FlaskConical, KeyRound, Laptop, Loader2, MoreHorizontal, Pause, Play, Plug, Plus, Search, Trash2, X, Zap } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { FileChip, StoredImage } from "@/components/attachments";
import { openAttachment } from "@/lib/attachments";
import { ScreenTab } from "@/components/bot-screen";
import { LookPicker } from "@/components/look-picker";
import { Markdown } from "@/components/markdown";
import { StatusDot } from "@/components/status";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EvalsTab } from "./evals-tab";
import { Textarea } from "@/components/ui/textarea";
import { useAgentAction, useAllowlist, useBotFiles, useBotProfile, useRevokeAllowed, useConnectionCatalog, useConnectionMutations, useConnections, useHealth, useRoutineMutations, useRoutineRuns, useRoutines, useTriggerMutations, useTriggers, useUpdateBot } from "@/hooks/queries";
import { useMediaQuery } from "@/hooks/use-media-query";
import { formatAgo, formatTokens, formatUsd } from "@/lib/format";
import type { BotProfile, CatalogEntry, Connection, Routine, Trigger, TriggerKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export type PanelTab = "perfil" | "pantalla" | "archivos" | "rutinas" | "eventos" | "conexiones" | "evals";

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

type Cadence = "daily" | "weekdays" | "weekly" | "hourly" | "custom";
const CADENCES: Record<Cadence, string> = {
  daily: "Todos los días",
  weekdays: "Días hábiles",
  weekly: "Cada lunes",
  hourly: "Cada hora",
  custom: "Cron personalizado",
};

function toCron(cadence: Cadence, time: string, custom: string): string {
  const [h, m] = time.split(":").map(Number);
  return {
    daily: `${m} ${h} * * *`,
    weekdays: `${m} ${h} * * 1-5`,
    weekly: `${m} ${h} * * 1`,
    hourly: "0 * * * *",
    custom: custom.trim(),
  }[cadence];
}

/** Reads back the cron shapes this panel writes; anything else is shown as the raw expression. */
export function describeSchedule(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return expr;
  const [m, h, dom, mon, dow] = parts;
  if (m === "0" && h === "*" && dom === "*" && mon === "*" && dow === "*") return "Cada hora";
  if (!/^\d+$/.test(m) || !/^\d+$/.test(h) || dom !== "*" || mon !== "*") return expr;
  const at = `a las ${h}:${m.padStart(2, "0")}`;
  if (dow === "*") return `Todos los días ${at}`;
  if (dow === "1-5") return `Días hábiles ${at}`;
  if (/^[0-6]$/.test(dow)) return `Cada ${WEEKDAYS[Number(dow)]} ${at}`;
  return expr;
}

const COMPUTERS = [
  { id: "sandbox", icon: Box, label: "Su propia computadora", hint: "Un contenedor solo para este bot. Solo ve su carpeta de trabajo." },
  { id: "mac", icon: Laptop, label: "Tu Mac", hint: "Ve tus archivos y tu navegador. Cada comando riesgoso pasa por el revisor." },
] as const;

/** What Iván approved with "Permitir siempre", so he can see what the bot no longer asks about and take it back. */
function AllowedCommands({ bot }: { bot: string }) {
  const allowlist = useAllowlist(bot);
  const revoke = useRevokeAllowed(bot);
  if (!allowlist.data?.length) return null;
  return (
    <div className="space-y-2 border-t pt-5">
      <p className="text-sm font-medium">Ya no te pregunta por</p>
      <ul className="space-y-1.5">
        {allowlist.data.map((pattern) => (
          <li key={pattern} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{pattern}</span>
            <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(pattern)}>
              Volver a preguntar
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the bot delivered (its /workspace/salida) and its notes, newest first. */
function FilesTab({ bot }: { bot: string }) {
  const files = useBotFiles(bot);
  if (files.isLoading) return <Skeleton className="h-32" />;
  if (files.isError) return <p className="text-destructive text-sm">{files.error.message}</p>;
  if (!files.data?.length)
    return <p className="text-muted-foreground text-sm">{bot} todavía no te ha entregado archivos. Lo que guarde en /workspace/salida o en sus notas aparece aquí.</p>;
  const images = files.data.filter((f) => f.kind === "image");
  const documents = files.data.filter((f) => f.kind === "file");
  return (
    <div className="space-y-4">
      {images.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {images.map((f) => (
            <StoredImage key={f.path} bot={bot} path={f.path} name={f.name} className="aspect-square w-full object-cover" />
          ))}
        </div>
      )}
      <ul className="space-y-2">
        {documents.map((f) => (
          <li key={f.path}>
            <FileChip name={f.name} detail={`${f.path.split("/")[1]} · ${formatAgo(f.modifiedAt)}`} onClick={() => openAttachment(bot, f)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ComputerPicker({ profile }: { profile: BotProfile }) {
  const update = useUpdateBot(profile.name);
  const current = COMPUTERS.find((c) => c.id === profile.computer) ?? COMPUTERS[1];
  return (
    <div className="space-y-2 border-t pt-5">
      <p className="text-sm font-medium">Dónde trabaja</p>
      <div className="grid grid-cols-2 gap-2">
        {COMPUTERS.map(({ id, icon: Icon, label }) => (
          <Button
            key={id}
            type="button"
            variant={profile.computer === id ? "default" : "outline"}
            disabled={update.isPending}
            onClick={() => profile.computer !== id && update.mutate({ computer: id })}
            aria-pressed={profile.computer === id}
          >
            <Icon />
            {label}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{current.hint} El cambio aplica cuando el bot termine lo que esté haciendo.</p>
    </div>
  );
}

function ProfileTab({ profile }: { profile: BotProfile }) {
  const update = useUpdateBot(profile.name);
  const action = useAgentAction();
  const health = useHealth();
  const up = health.data?.find((h) => h.agent === profile.name)?.up;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saved = {
    description: profile.description,
    instructions: profile.instructions,
    domains: profile.domains.join(", "),
    provider: profile.provider,
    model: profile.model,
  };
  // Only Iván's edits live in state: a refetch (window focus, avatar change) updates the rest without losing them.
  const [edits, setEdits] = useState<Partial<typeof saved>>({});
  const form = { ...saved, ...edits };
  const isDsa = profile.kind === "dsa";
  const dirty =
    form.description !== profile.description ||
    form.instructions !== profile.instructions ||
    form.domains !== profile.domains.join(", ") ||
    form.provider !== profile.provider ||
    form.model !== profile.model;

  function save(e: FormEvent) {
    e.preventDefault();
    update.mutate(
      {
        ...(form.description !== profile.description && { description: form.description }),
        ...(form.instructions !== profile.instructions && { instructions: form.instructions }),
        ...(form.domains !== profile.domains.join(", ") && { domains: form.domains.split(",").map((d) => d.trim()).filter(Boolean) }),
        ...((form.provider !== profile.provider || form.model !== profile.model) && { model: { provider: form.provider, default: form.model } }),
      },
      { onSuccess: () => setEdits({}) },
    );
  }

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setEdits((prev) => ({ ...prev, [key]: e.target.value }));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <BotAvatar name={profile.name} avatar={profile.avatar} color={profile.color} size={56} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-semibold">{profile.name}</p>
          <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
            <StatusDot up={up} />
            {up === false ? "Estacionado" : isDsa ? "Bot" : "Orquestador"}
          </p>
        </div>
        {isDsa && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={`Acciones de ${profile.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {up === false ? (
                <DropdownMenuItem onSelect={() => action.mutate({ name: profile.name, action: "start" })}>
                  <Play />
                  Reactivar
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => action.mutate({ name: profile.name, action: "stop" })}>
                  <Pause />
                  Estacionar
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
                <Trash2 />
                Eliminar
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {isDsa && (
        <div className="space-y-2">
          <Label>Cara</Label>
          <LookPicker name={profile.name} value={{ avatar: profile.avatar, color: profile.color }} onChange={(look) => look && update.mutate(look)} />
        </div>
      )}

      <form onSubmit={save} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="bot-description">Para qué es</Label>
          <Input id="bot-description" value={form.description} onChange={set("description")} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="bot-instructions">Instrucciones</Label>
          <Textarea id="bot-instructions" value={form.instructions} onChange={set("instructions")} className="min-h-56 font-mono text-[13px]" />
          <p className="text-muted-foreground text-xs">Su SOUL.md. Las reglas de cómo trabaja dentro de Mack se agregan solas.</p>
        </div>
        {isDsa && (
          <div className="space-y-2">
            <Label htmlFor="bot-domains">Temas que le tocan</Label>
            <Input id="bot-domains" value={form.domains} onChange={set("domains")} placeholder="gastos, factura, sat" />
            <p className="text-muted-foreground text-xs">Matrix y los grupos le pasan los mensajes que mencionan estos temas.</p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="bot-provider">Proveedor</Label>
            <Input id="bot-provider" value={form.provider} onChange={set("provider")} className="font-mono text-[13px]" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bot-model">Modelo</Label>
            <Input id="bot-model" value={form.model} onChange={set("model")} className="font-mono text-[13px]" />
          </div>
        </div>
        <Button type="submit" disabled={!dirty || update.isPending} className="w-full">
          {update.isPending && <Loader2 className="animate-spin" />}
          Guardar cambios
        </Button>
      </form>

      <ComputerPicker profile={profile} />

      <AllowedCommands bot={profile.name} />

      <div className="space-y-2 border-t pt-5">
        <p className="text-sm font-medium">Este mes</p>
        <p className="text-2xl font-semibold tabular-nums">{formatTokens(profile.spend.tokens)} tokens</p>
        <p className="text-muted-foreground text-sm">
          {formatUsd(profile.spend.usd)}
          {profile.budget?.monthlyTokens ? ` de un límite de ${formatTokens(profile.budget.monthlyTokens)} tokens` : profile.budget?.monthlyUsd ? ` de un límite de ${formatUsd(profile.budget.monthlyUsd)}` : ", sin límite"}
          . El límite se cambia en el Ledger.
        </p>
        {profile.packs.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-2">
            {profile.packs.map((p) => (
              <Badge key={p} variant="outline" className="font-mono font-normal">
                {p}
              </Badge>
            ))}
          </div>
        )}
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar a {profile.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borra su perfil de Hermes: memoria, chat, rutinas y llaves. El historial de gasto se queda en el Ledger. No se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90 text-white"
              onClick={() => action.mutate({ name: profile.name, action: "remove" }, { onSuccess: () => (window.location.hash = "/bot/mack") })}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function RoutineRuns({ bot, routine }: { bot: string; routine: Routine }) {
  const runs = useRoutineRuns(bot, routine.id, true);
  if (runs.isLoading) return <Skeleton className="h-16" />;
  if (!runs.data?.length) return <p className="text-muted-foreground text-sm">Todavía no ha corrido.</p>;
  return (
    <ol className="space-y-3">
      {runs.data.map((r) => (
        <li key={r.id} className={cn("bg-background rounded-md border p-3", r.failed && "border-destructive/50")}>
          <p className={cn("text-muted-foreground mb-1.5 text-xs", r.failed && "text-destructive")}>
            {new Date(r.at).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}
            {r.failed && " · falló"}
          </p>
          <Markdown className="max-h-64 overflow-y-auto text-sm">{r.output}</Markdown>
        </li>
      ))}
    </ol>
  );
}

function RoutineItem({ bot, routine }: { bot: string; routine: Routine }) {
  const { action, remove } = useRoutineMutations(bot);
  const [open, setOpen] = useState(false);
  const failed = routine.lastStatus && routine.lastStatus !== "ok" && routine.lastStatus !== "success";
  return (
    <li className="bg-card rounded-lg border">
      <div className="flex items-start gap-3 p-3">
        <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <p className="flex items-center gap-1.5 font-medium">
            <span className="truncate">{routine.name}</span>
            <ChevronDown className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-180")} />
          </p>
          <p className="text-muted-foreground text-sm">{describeSchedule(routine.schedule)}</p>
          <p className={cn("text-xs", failed ? "text-destructive" : "text-muted-foreground")}>
            {routine.lastRunAt ? `Última vez ${formatAgo(routine.lastRunAt)}${failed ? `: ${routine.lastError ?? routine.lastStatus}` : ""}` : "Aún no corre"}
          </p>
        </button>
        <Switch
          checked={routine.enabled}
          aria-label={routine.enabled ? `Pausar ${routine.name}` : `Activar ${routine.name}`}
          onCheckedChange={(on) => action.mutate({ id: routine.id, action: on ? "resume" : "pause" })}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mt-1 size-8" aria-label={`Acciones de ${routine.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => action.mutate({ id: routine.id, action: "run" })}>
              <Zap />
              Correr ahora
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => remove.mutate(routine.id)}>
              <Trash2 />
              Eliminar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <div className="space-y-3 border-t p-3">
          <p className="text-sm whitespace-pre-wrap">{routine.prompt}</p>
          <RoutineRuns bot={bot} routine={routine} />
        </div>
      )}
    </li>
  );
}

function NewRoutine({ bot, onDone }: { bot: string; onDone: () => void }) {
  const { create } = useRoutineMutations(bot);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cadence, setCadence] = useState<Cadence>("weekdays");
  const [time, setTime] = useState("08:00");
  const [custom, setCustom] = useState("");
  const schedule = toCron(cadence, time, custom);

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate(
      { name: name.trim(), prompt: prompt.trim(), schedule, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { onSuccess: onDone },
    );
  }

  return (
    <form onSubmit={submit} className="bg-card space-y-4 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <p className="font-medium">Nueva rutina</p>
        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={onDone} aria-label="Cancelar">
          <X />
        </Button>
      </div>
      <div className="space-y-2">
        <Label htmlFor="routine-name">Nombre</Label>
        <Input id="routine-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Corte de la mañana" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="routine-prompt">Qué hace</Label>
        <Textarea id="routine-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Revisa mis gastos de ayer y avísame si algo se sale de lo normal." className="min-h-24" />
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div className="space-y-2">
          <Label htmlFor="routine-cadence">Cuándo</Label>
          <Select value={cadence} onValueChange={(v) => setCadence(v as Cadence)}>
            <SelectTrigger id="routine-cadence" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CADENCES).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {cadence !== "hourly" && cadence !== "custom" && (
          <div className="space-y-2">
            <Label htmlFor="routine-time">Hora</Label>
            <Input id="routine-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-32" />
          </div>
        )}
      </div>
      {cadence === "custom" && <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="*/30 9-18 * * 1-5" className="font-mono text-[13px]" aria-label="Expresión cron" />}
      <Button type="submit" className="w-full" disabled={!name.trim() || !prompt.trim() || !schedule || create.isPending}>
        {create.isPending && <Loader2 className="animate-spin" />}
        Crear rutina
      </Button>
    </form>
  );
}

function RoutinesTab({ bot }: { bot: string }) {
  const routines = useRoutines(bot);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    setAdding(false);
  }, [bot]);

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        {bot} trabaja solo a la hora que le digas, aunque no estés aquí. Cada corrida queda en su historial.
      </p>
      {adding ? (
        <NewRoutine bot={bot} onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" className="w-full" onClick={() => setAdding(true)}>
          <Plus />
          Nueva rutina
        </Button>
      )}
      {routines.isLoading ? (
        <Skeleton className="h-20" />
      ) : routines.isError ? (
        <p className="text-destructive text-sm">{routines.error.message}</p>
      ) : (
        <ul className="space-y-2">
          {routines.data?.map((r) => (
            <RoutineItem key={r.id} bot={bot} routine={r} />
          ))}
        </ul>
      )}
    </div>
  );
}

function CopyField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs">{label}</p>
      <div className="flex items-center gap-1">
        <code className="bg-muted min-w-0 flex-1 truncate rounded px-2 py-1 font-mono text-[12px]">{shown ? value : "•".repeat(24)}</code>
        {secret && (
          <Button variant="ghost" size="icon" className="size-7" onClick={() => setShown(!shown)} aria-label={shown ? `Ocultar ${label}` : `Mostrar ${label}`}>
            {shown ? <EyeOff /> : <Eye />}
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-7" onClick={copy} aria-label={`Copiar ${label}`}>
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}

const KIND_LABEL: Record<TriggerKind, string> = { webhook: "Webhook", github: "GitHub" };

function SetupHint({ trigger }: { trigger: Trigger }) {
  if (trigger.kind === "github")
    return (
      <p className="text-muted-foreground text-xs">
        En GitHub: Settings → Webhooks → Add webhook. Payload URL y Secret de arriba, Content type <code>application/json</code>
        {trigger.githubEvents.length ? `, eventos: ${trigger.githubEvents.join(", ")}.` : "."}
      </p>
    );
  return (
    <p className="text-muted-foreground text-xs">
      Manda un POST con cuerpo JSON y el header <code>Authorization: Bearer &lt;secreto&gt;</code>. Sirve con Zapier, Make, IFTTT o cualquier servicio con webhooks.
    </p>
  );
}

function TriggerItem({ bot, trigger }: { bot: string; trigger: Trigger }) {
  const { toggle, test, remove } = useTriggerMutations(bot);
  const [open, setOpen] = useState(false);
  return (
    <li className="bg-card rounded-lg border">
      <div className="flex items-start gap-3 p-3">
        <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <p className="flex items-center gap-1.5 font-medium">
            <span className="truncate">{trigger.name}</span>
            <Badge variant="secondary">{KIND_LABEL[trigger.kind]}</Badge>
            <ChevronDown className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-180")} />
          </p>
          <p className="text-muted-foreground text-xs">{trigger.lastFiredAt ? `Último evento ${formatAgo(trigger.lastFiredAt)}` : "Aún no recibe eventos"}</p>
        </button>
        <Switch
          checked={trigger.enabled}
          aria-label={trigger.enabled ? `Pausar ${trigger.name}` : `Activar ${trigger.name}`}
          onCheckedChange={(enabled) => toggle.mutate({ id: trigger.id, enabled })}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="-mt-1 size-8" aria-label={`Acciones de ${trigger.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => test.mutate(trigger.id)} disabled={!trigger.enabled}>
              <FlaskConical />
              Mandar evento de prueba
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => remove.mutate(trigger.id)}>
              <Trash2 />
              Eliminar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <div className="space-y-3 border-t p-3">
          <p className="text-sm whitespace-pre-wrap">{trigger.instructions}</p>
          <CopyField label="URL" value={trigger.url} />
          <CopyField label="Secreto" value={trigger.secret} secret />
          <SetupHint trigger={trigger} />
        </div>
      )}
    </li>
  );
}

function NewTrigger({ bot, onDone }: { bot: string; onDone: () => void }) {
  const { create } = useTriggerMutations(bot);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TriggerKind>("github");
  const [instructions, setInstructions] = useState("");
  const [events, setEvents] = useState("pull_request");
  const githubEvents = kind === "github" ? events.split(/[\s,]+/).filter(Boolean) : [];

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate({ name: name.trim(), kind, instructions: instructions.trim(), githubEvents }, { onSuccess: onDone });
  }

  return (
    <form onSubmit={submit} className="bg-card space-y-4 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <p className="font-medium">Nuevo trigger</p>
        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={onDone} aria-label="Cancelar">
          <X />
        </Button>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div className="space-y-2">
          <Label htmlFor="trigger-name">Nombre</Label>
          <Input id="trigger-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="PRs de mack" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="trigger-kind">Origen</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as TriggerKind)}>
            <SelectTrigger id="trigger-kind" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(KIND_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {kind === "github" && (
        <div className="space-y-2">
          <Label htmlFor="trigger-events">Eventos de GitHub</Label>
          <Input id="trigger-events" value={events} onChange={(e) => setEvents(e.target.value)} placeholder="pull_request, issues" className="font-mono text-[13px]" />
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="trigger-instructions">Qué hace cuando llega un evento</Label>
        <Textarea
          id="trigger-instructions"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Resume cada PR nuevo en 3 líneas y marca riesgos. No me avises de los de dependabot."
          className="min-h-24"
        />
      </div>
      <Button type="submit" className="w-full" disabled={!name.trim() || !instructions.trim() || create.isPending}>
        {create.isPending && <Loader2 className="animate-spin" />}
        Crear trigger
      </Button>
    </form>
  );
}

function TriggersTab({ bot }: { bot: string }) {
  const triggers = useTriggers(bot);
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        {bot} despierta cuando otro servicio le manda un evento. Si hay algo que contarte, te escribe en el chat; si no, se queda callado.
      </p>
      {adding ? (
        <NewTrigger bot={bot} onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" className="w-full" onClick={() => setAdding(true)}>
          <Plus />
          Nuevo trigger
        </Button>
      )}
      {triggers.isLoading ? (
        <Skeleton className="h-20" />
      ) : triggers.isError ? (
        <p className="text-destructive text-sm">{triggers.error.message}</p>
      ) : (
        <ul className="space-y-2">
          {triggers.data?.map((t) => (
            <TriggerItem key={t.id} bot={bot} trigger={t} />
          ))}
        </ul>
      )}
    </div>
  );
}

const FLOW_POLL_MS = 2_000;
const FLOW_TIMEOUT_MS = 5 * 60_000;

function ConnectionItem({ bot, connection }: { bot: string; connection: Connection }) {
  const { connect, remove, flow, refresh } = useConnectionMutations(bot);
  const [waiting, setWaiting] = useState(false);

  async function authorize() {
    // Opened before the request so the browser treats it as a click, not a popup.
    const tab = window.open("about:blank", "_blank");
    const started = await connect.mutateAsync(connection.name).catch(() => null);
    if (!started?.authorizationUrl) {
      tab?.close();
      if (started?.error) toast.error(started.error);
      return;
    }
    if (tab) tab.location.href = started.authorizationUrl;
    else window.location.href = started.authorizationUrl;
    setWaiting(true);
    const deadline = Date.now() + FLOW_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, FLOW_POLL_MS));
      const status = await flow(started.flowId).catch(() => null);
      if (!status || status.status === "authorization_required" || status.status === "pending") continue;
      if (status.status === "approved")
        toast.success(`${connection.name} conectado${status.tools?.length ? ` con ${status.tools.length} herramientas` : ""}. ${bot} las tiene en unos segundos.`);
      else toast.error(status.error ?? "No se completó el permiso.");
      break;
    }
    setWaiting(false);
    refresh();
  }

  return (
    <li className="bg-card flex items-start gap-3 rounded-lg border p-3">
      <Plug className="text-muted-foreground mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 font-medium">
          <span className="truncate">{connection.name}</span>
          {connection.auth === "oauth" && (
            <Badge variant={connection.connected ? "secondary" : "outline"}>{connection.connected ? "Conectado" : "Falta permiso"}</Badge>
          )}
        </p>
        {connection.url && <p className="text-muted-foreground truncate font-mono text-[12px]">{connection.url}</p>}
      </div>
      {connection.auth === "oauth" && (
        <Button size="sm" variant={connection.connected ? "ghost" : "default"} onClick={authorize} disabled={waiting || connect.isPending}>
          {waiting ? <Loader2 className="animate-spin" /> : <KeyRound />}
          {waiting ? "Esperando permiso" : connection.connected ? "Reconectar" : "Conectar"}
        </Button>
      )}
      <Button variant="ghost" size="icon" className="size-8" onClick={() => remove.mutate(connection.name)} aria-label={`Quitar ${connection.name}`}>
        <Trash2 />
      </Button>
    </li>
  );
}

function NewConnection({ bot, onDone }: { bot: string; onDone: () => void }) {
  const { add } = useConnectionMutations(bot);
  const catalog = useConnectionCatalog(true);
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState({ name: "", url: "" });
  const matches = (catalog.data ?? []).filter((e) => `${e.name} ${e.description}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);

  const pick = (e: CatalogEntry) => add.mutate({ name: e.name, url: e.url, auth: e.auth === "oauth" ? "oauth" : "none" }, { onSuccess: onDone });
  function submitCustom(e: FormEvent) {
    e.preventDefault();
    add.mutate({ name: custom.name.trim(), url: custom.url.trim(), auth: "oauth" }, { onSuccess: onDone });
  }

  return (
    <div className="bg-card space-y-4 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <p className="font-medium">Nueva conexión</p>
        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={onDone} aria-label="Cancelar">
          <X />
        </Button>
      </div>
      <div className="relative">
        <Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Linear, Notion, Asana…" className="pl-8" aria-label="Buscar servicio" />
      </div>
      {catalog.isLoading ? (
        <Skeleton className="h-24" />
      ) : catalog.isError ? (
        <p className="text-destructive text-sm">{catalog.error.message}</p>
      ) : (
        <ul className="space-y-1">
          {matches.map((e) => (
            <li key={e.name}>
              <button type="button" onClick={() => pick(e)} disabled={add.isPending} className="hover:bg-muted w-full rounded-md px-2 py-1.5 text-left">
                <p className="text-sm font-medium">{e.name}</p>
                <p className="text-muted-foreground line-clamp-1 text-xs">{e.description}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submitCustom} className="space-y-2 border-t pt-3">
        <p className="text-muted-foreground text-xs">¿No está? Pega la URL del servidor MCP remoto.</p>
        <div className="grid grid-cols-[8rem_1fr] gap-2">
          <Input value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} placeholder="nombre" aria-label="Nombre de la conexión" />
          <Input value={custom.url} onChange={(e) => setCustom({ ...custom, url: e.target.value })} placeholder="https://…/mcp" className="font-mono text-[13px]" aria-label="URL del servidor MCP" />
        </div>
        <Button type="submit" variant="secondary" className="w-full" disabled={!custom.name.trim() || !custom.url.trim() || add.isPending}>
          {add.isPending && <Loader2 className="animate-spin" />}
          Agregar
        </Button>
      </form>
    </div>
  );
}

function ConnectionsTab({ bot }: { bot: string }) {
  const connections = useConnections(bot);
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Apps que {bot} puede usar con tu permiso. Los tokens se quedan en su perfil en esta Mac y el modelo nunca los ve; cada bot pide su propio permiso.
      </p>
      {adding ? (
        <NewConnection bot={bot} onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" className="w-full" onClick={() => setAdding(true)}>
          <Plus />
          Nueva conexión
        </Button>
      )}
      {connections.isLoading ? (
        <Skeleton className="h-16" />
      ) : connections.isError ? (
        <p className="text-destructive text-sm">{connections.error.message}</p>
      ) : (
        <ul className="space-y-2">
          {connections.data?.map((c) => (
            <ConnectionItem key={c.name} bot={bot} connection={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PanelBody({ name, tab, onTabChange, onAskScreen }: { name: string; tab: PanelTab; onTabChange: (t: PanelTab | null) => void; onAskScreen?: () => void }) {
  const profile = useBotProfile(name);
  return (
    <Tabs value={tab} onValueChange={(v) => onTabChange(v as PanelTab)} className="flex h-full flex-col gap-0">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        {/* Seven tabs don't fit in 384 px: they scroll, and the fade says there's more. */}
        <div className="min-w-0 flex-1 overflow-x-auto [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none]">
        <TabsList>
          <TabsTrigger value="perfil">Perfil</TabsTrigger>
          <TabsTrigger value="pantalla">Pantalla</TabsTrigger>
          <TabsTrigger value="archivos">Archivos</TabsTrigger>
          <TabsTrigger value="rutinas">Rutinas</TabsTrigger>
          <TabsTrigger value="eventos">Eventos</TabsTrigger>
          <TabsTrigger value="conexiones">Conexiones</TabsTrigger>
          <TabsTrigger value="evals">Evals</TabsTrigger>
        </TabsList>
        </div>
        <Button variant="ghost" size="icon" className="shrink-0" onClick={() => onTabChange(null)} aria-label="Cerrar panel">
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <TabsContent value="perfil">
          {profile.data ? <ProfileTab key={name} profile={profile.data} /> : <Skeleton className="h-64" />}
        </TabsContent>
        <TabsContent value="pantalla">
          {profile.data ? <ScreenTab key={name} bot={name} sandboxed={profile.data.computer === "sandbox"} onAsk={onAskScreen} /> : <Skeleton className="h-64" />}
        </TabsContent>
        <TabsContent value="archivos">
          <FilesTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="rutinas">
          <RoutinesTab bot={name} />
        </TabsContent>
        <TabsContent value="eventos">
          <TriggersTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="conexiones">
          <ConnectionsTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="evals">
          <EvalsTab key={name} bot={name} />
        </TabsContent>
      </div>
    </Tabs>
  );
}

/** Docked beside the chat on wide screens, a sheet on narrow ones. */
export function BotPanel({
  name,
  tab,
  onTabChange,
  onAskScreen,
}: {
  name: string;
  tab: PanelTab | null;
  onTabChange: (t: PanelTab | null) => void;
  onAskScreen?: () => void;
}) {
  const wide = useMediaQuery("(min-width: 1180px)");
  if (wide)
    return tab ? (
      <aside className="bg-background w-96 shrink-0 border-l">
        <PanelBody name={name} tab={tab} onTabChange={onTabChange} onAskScreen={onAskScreen} />
      </aside>
    ) : null;
  return (
    <Sheet open={tab !== null} onOpenChange={(o) => !o && onTabChange(null)}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-md [&>button:last-child]:hidden">
        <SheetTitle className="sr-only">Perfil de {name}</SheetTitle>
        {tab && <PanelBody name={name} tab={tab} onTabChange={onTabChange} onAskScreen={onAskScreen} />}
      </SheetContent>
    </Sheet>
  );
}
