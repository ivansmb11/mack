import { Loader2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { post } from "@/lib/api";
import type { ApprovalChoice, ApprovalRequest } from "@/lib/types";

const CHOICE_LABEL: Record<ApprovalChoice, string> = {
  once: "Permitir esta vez",
  session: "Permitir en este chat",
  always: "Siempre este tipo",
  deny: "No",
};


export function ApprovalCard({ approval, bot, onAnswered }: { approval: ApprovalRequest; bot: string; onAnswered: () => void }) {
  const [sending, setSending] = useState<ApprovalChoice | null>(null);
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
    <div className="border-amber-400 bg-amber-100 max-w-[min(68ch,85%)] rounded-xl border p-4" role="alert">
      <p className="flex items-center gap-2 font-medium">
        <ShieldAlert className="text-amber-900 size-4" />
        {bot} necesita tu permiso
      </p>
      {approval.description && <p className="text-muted-foreground mt-1 text-sm">{approval.description}</p>}
      {approval.command && <pre className="bg-background mt-3 overflow-x-auto rounded-md border p-2.5 font-mono text-xs whitespace-pre-wrap">{approval.command}</pre>}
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
      {approval.choices.includes("always") && approval.description && (
        <p className="text-muted-foreground mt-2 text-xs">
          "Siempre este tipo" deja de preguntarte por comandos de tipo "{approval.description}". Lo puedes revocar en su Perfil.
        </p>
      )}
    </div>
  );
}
