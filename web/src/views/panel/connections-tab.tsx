import { KeyRound, Loader2, Plug, Plus, Search, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { type FormEvent, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useConnectionCatalog, useConnectionMutations, useConnections } from "@/hooks/queries";
import type { CatalogEntry, Connection } from "@/lib/types";

import { toast } from "sonner";

const FLOW_POLL_MS = 2_000;
const FLOW_TIMEOUT_MS = 5 * 60_000;

function ConnectionItem({ bot, connection }: { bot: string; connection: Connection }) {
  const { connect, remove, flow, refresh } = useConnectionMutations(bot);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
      <Button variant="ghost" size="icon" className="size-8" onClick={() => setConfirmDelete(true)} aria-label={`Quitar ${connection.name}`}>
        <Trash2 />
      </Button>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`¿Quitar la conexión «${connection.name}»?`}
        description={`${bot} deja de poder usarla y se borran sus tokens. Para volver a usarla tendrás que dar permiso otra vez.`}
        confirmLabel="Quitar"
        onConfirm={() => remove.mutate(connection.name)}
      />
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

export function ConnectionsTab({ bot }: { bot: string }) {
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
