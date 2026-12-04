import { ChevronDown, Loader2, MoreHorizontal, Plus, Trash2, X, Zap } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useRoutineMutations, useRoutineRuns, useRoutines } from "@/hooks/queries";
import { formatAgo } from "@/lib/format";
import type { Routine } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";

import { CADENCES, type Cadence, describeSchedule, toCron } from "@/lib/schedule";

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
  const [confirmDelete, setConfirmDelete] = useState(false);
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
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
              <Trash2 />
              Eliminar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`¿Eliminar la rutina «${routine.name}»?`}
        description="Deja de correr y se pierde su historial de corridas. No se puede deshacer."
        onConfirm={() => remove.mutate(routine.id)}
      />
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

export function RoutinesTab({ bot }: { bot: string }) {
  const routines = useRoutines(bot);
  const [adding, setAdding] = useState(false);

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
