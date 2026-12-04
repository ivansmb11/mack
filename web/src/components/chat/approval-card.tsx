import { Clock, Loader2, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { post } from "@/lib/api";
import type { ApprovalChoice, ApprovalRequest } from "@/lib/types";
import { cn } from "@/lib/utils";

const CHOICE_LABEL: Record<ApprovalChoice, string> = {
  once: "Permitir esta vez",
  session: "Permitir en este chat",
  always: "Siempre este tipo",
  deny: "No",
};

function useSecondsLeft(expiresAt?: string): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000)) : null;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export function ApprovalCard({ approval, bot, during, onAnswered }: { approval: ApprovalRequest; bot: string; during?: string; onAnswered: () => void }) {
  const [sending, setSending] = useState<ApprovalChoice | null>(null);
  const secondsLeft = useSecondsLeft(approval.expiresAt);
  const expired = secondsLeft === 0;
  async function answer(choice: ApprovalChoice) {
    setSending(choice);
    try {
      await post(`/api/bots/${bot}/runs/${approval.runId}/approval`, { choice, ...(approval.requestId && { requestId: approval.requestId }) });
      onAnswered();
    } catch (err) {
      // Already answered (another click, tab or device): nothing is waiting anymore, so the card just goes away.
      if ((err as Error).message.includes("approval_not_pending")) onAnswered();
      else toast.error((err as Error).message);
    } finally {
      setSending(null);
    }
  }
  return (
    <div className={cn("max-w-[min(68ch,85%)] rounded-xl border p-4", expired ? "bg-muted" : "border-amber-400 bg-amber-100")} role={expired ? undefined : "alert"}>
      <p className="flex items-center gap-2 font-medium">
        <ShieldAlert className={cn("size-4", expired ? "text-muted-foreground" : "text-amber-900")} />
        {expired ? `Se venció el permiso que pidió ${bot}` : `${bot} necesita tu permiso`}
        {secondsLeft !== null && !expired && (
          <span className="text-amber-900 ml-auto flex items-center gap-1 text-xs font-normal tabular-nums" title="Si no contestas, se niega solo y el bot sigue sin hacerlo">
            <Clock className="size-3.5" />
            Vence en {clock(secondsLeft)}
          </span>
        )}
      </p>
      {during && <p className="text-muted-foreground mt-0.5 text-xs">Mientras trabajaba en: {during}</p>}
      {approval.description && <p className="text-muted-foreground mt-1 text-sm">{approval.description}</p>}
      {approval.command && <pre className="bg-background mt-3 overflow-x-auto rounded-md border p-2.5 font-mono text-xs whitespace-pre-wrap">{approval.command}</pre>}
      {expired ? (
        <p className="text-muted-foreground mt-3 text-sm">Nadie contestó a tiempo: se negó y {bot} siguió sin hacerlo.</p>
      ) : (
      <div className="mt-3 flex flex-wrap gap-2">
        {approval.choices.map((c) => (
          <Button
            key={c}
            size="sm"
            variant={c === "once" ? "default" : c === "deny" ? "ghost" : "secondary"}
            disabled={sending !== null}
            onClick={() => answer(c)}
            title={c === "always" && approval.description ? `Deja de preguntarte por cualquier comando de tipo "${approval.description}"` : undefined}
          >
            {sending === c && <Loader2 className="animate-spin" />}
            {CHOICE_LABEL[c]}
          </Button>
        ))}
      </div>
      )}
      {!expired && approval.choices.includes("always") && approval.description && (
        <p className="text-muted-foreground mt-2 text-xs">
          "Siempre este tipo" deja de preguntarte por comandos de tipo "{approval.description}". Lo puedes revocar en su Perfil.
        </p>
      )}
    </div>
  );
}
