import { Box, Laptop, Loader2, MoreHorizontal, Pause, Play, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { LookPicker } from "@/components/look-picker";
import { StatusDot } from "@/components/status";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAgentAction, useAllowlist, useRevokeAllowed, useHealth, useUpdateBot } from "@/hooks/queries";
import { formatTokens, formatUsd } from "@/lib/format";

import type { BotProfile } from "@/lib/types";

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

export function ProfileTab({ profile }: { profile: BotProfile }) {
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

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`¿Eliminar a ${profile.name}?`}
        description="Se borra su perfil de Hermes: memoria, chat, rutinas y llaves. El historial de gasto se queda en el Ledger. No se puede deshacer."
        onConfirm={() => action.mutate({ name: profile.name, action: "remove" }, { onSuccess: () => (window.location.hash = "/bot/mack") })}
      />
    </div>
  );
}
