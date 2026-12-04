import { LoadError } from "@/components/page-header";
import { CheckCircle2, ChevronDown, CircleX, FlaskConical, Loader2, Play, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useEvalCases, useEvalMutations, useEvalRuns } from "@/hooks/queries";
import { formatAgo, formatTokens } from "@/lib/format";
import type { EvalCase, EvalCaseResult, EvalCheck, EvalRun } from "@/lib/types";
import { ConfirmDialog } from "@/components/confirm-dialog";

function describeCheck(c: EvalCheck): string {
  if (c.type === "silent") return "Responde exactamente [SILENT]";
  if (c.type === "not_silent") return "No se queda callado";
  if (c.type === "contains") return `Menciona «${c.text}»`;
  if (c.type === "not_contains") return `No incluye «${c.text}»`;
  return c.text;
}

function ResultItem({ result, onRetry }: { result: EvalCaseResult; onRetry: () => void }) {
  const [open, setOpen] = useState(!result.passed);
  const Icon = result.passed ? CheckCircle2 : CircleX;
  return (
    <li className="rounded-lg border">
      <button type="button" className="flex w-full items-center gap-2 p-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon className={result.passed ? "size-4 shrink-0 text-emerald-600" : "text-destructive size-4 shrink-0"} />
        <span className="min-w-0 flex-1 truncate text-sm">{result.name}</span>
        {result.contract && (
          <Badge variant="outline" className="font-normal">
            contrato
          </Badge>
        )}
        <ChevronDown className={`text-muted-foreground size-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-2 border-t p-3 text-sm">
          <ul className="space-y-1">
            {result.checks.map((c, i) => (
              <li key={i} className="flex gap-2">
                <span className={c.pass ? "text-emerald-600" : "text-destructive"}>{c.pass ? "✓" : "✗"}</span>
                <span>
                  {describeCheck(c.check)}
                  {!c.pass && c.why && <span className="text-muted-foreground"> · {c.why}</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground bg-muted/50 rounded-md p-2 text-xs whitespace-pre-wrap">{result.reply || "(respuesta vacía)"}</p>
          {!result.passed && (
            <Button variant="ghost" size="sm" onClick={onRetry}>
              <RotateCcw />
              Correr solo este caso
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function RunSummary({ run, onRetry }: { run: EvalRun; onRetry: (id: string) => void }) {
  if (run.status === "running")
    return (
      <div className="text-muted-foreground flex items-center gap-2 rounded-lg border p-3 text-sm">
        <Loader2 className="size-4 animate-spin" />
        Corriendo {run.total} {run.total === 1 ? "caso" : "casos"} en un clon desechable…
      </div>
    );
  if (run.status === "failed") return <p className="text-destructive rounded-lg border p-3 text-sm">No se pudo correr: {run.error}</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="text-2xl font-semibold tabular-nums">
          {run.passed}/{run.total}
        </span>{" "}
        <span className="text-muted-foreground">
          {formatAgo(run.finishedAt)} · {formatTokens(run.tokens)} tokens
        </span>
      </p>
      <ul className="space-y-2">
        {[...run.results].sort((a, b) => Number(a.passed) - Number(b.passed)).map((r) => (
          <ResultItem key={r.id} result={r} onRetry={() => onRetry(r.id)} />
        ))}
      </ul>
    </div>
  );
}

function CaseItem({ item, onRemove }: { item: EvalCase; onRemove: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <li className="flex items-start gap-2 py-2">
      <FlaskConical className="text-muted-foreground mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm">{item.name}</p>
        <p className="text-muted-foreground truncate text-xs">{item.checks.map(describeCheck).join(" · ")}</p>
      </div>
      {!item.contract && (
        <Button variant="ghost" size="icon" className="size-7" onClick={() => setConfirmDelete(true)} aria-label={`Quitar caso ${item.name}`}>
          <Trash2 />
        </Button>
      )}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`¿Quitar el caso «${item.name}»?`}
        description="Las próximas corridas ya no lo revisan. No se puede deshacer."
        confirmLabel="Quitar"
        onConfirm={onRemove}
      />
    </li>
  );
}

export function EvalsTab({ bot }: { bot: string }) {
  const cases = useEvalCases(bot);
  const runs = useEvalRuns(bot);
  const { start, removeCase } = useEvalMutations(bot);
  const latest = runs.data?.[0];
  const running = latest?.status === "running";

  return (
    <div className="space-y-5">
      <p className="text-muted-foreground text-sm">
        Situaciones que {bot} debe seguir manejando bien. Corren contra un clon desechable, con su misma memoria y skills, encerrado en su propia caja: nada de
        lo que haga ahí toca al bot real.
      </p>
      <Button className="w-full" disabled={running || start.isPending || !cases.data?.length} onClick={() => start.mutate(undefined)}>
        {running || start.isPending ? <Loader2 className="animate-spin" /> : <Play />}
        Correr evals
      </Button>

      {runs.isError ? (
        <LoadError what="las corridas" error={runs.error} onRetry={() => runs.refetch()} />
      ) : runs.isLoading ? (
        <Skeleton className="h-24" />
      ) : (
        latest && <RunSummary run={latest} onRetry={(id) => start.mutate([id])} />
      )}

      <div className="space-y-1 border-t pt-4">
        <p className="text-sm font-medium">Casos</p>
        <p className="text-muted-foreground text-xs">Para agregar uno, cuéntale a Mack qué hizo mal {bot}; lo convierte en caso antes de arreglarlo.</p>
        {cases.isLoading ? (
          <Skeleton className="h-20" />
        ) : (
          <ul className="divide-y">
            {cases.data?.map((c) => (
              <CaseItem key={c.id} item={c} onRemove={() => removeCase.mutate(c.id)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
