import { Check, ChevronDown, Copy, Eye, EyeOff, FlaskConical, Loader2, MoreHorizontal, Plus, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { type FormEvent, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTriggerMutations, useTriggers } from "@/hooks/queries";
import { formatAgo } from "@/lib/format";
import type { Trigger, TriggerKind } from "@/lib/types";

import { cn } from "@/lib/utils";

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
  const [confirmDelete, setConfirmDelete] = useState(false);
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
        title={`¿Eliminar el trigger «${trigger.name}»?`}
        description="Su URL deja de funcionar y quien la llame recibirá un error. No se puede deshacer."
        onConfirm={() => remove.mutate(trigger.id)}
      />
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

export function TriggersTab({ bot }: { bot: string }) {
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
