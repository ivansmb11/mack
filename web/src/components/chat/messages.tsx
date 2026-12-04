import { CalendarClock, ChevronDown, Loader2, Users, Workflow, Wrench, Zap } from "lucide-react";
import { useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/lib/format";
import type { ActivityOrigin, ChatMessage, ToolStep } from "@/lib/types";
import { cn } from "@/lib/utils";
import { type Need } from "@/lib/needs";
import type { ToolRun } from "@/lib/chat-turn";
import { dayKey } from "@/lib/chat";

const dayLabel = new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long" });

export function DaySeparator({ iso }: { iso: string }) {
  const today = dayKey(new Date().toISOString()) === dayKey(iso);
  return (
    <li className="text-muted-foreground text-label-12 mt-6 mb-1 text-center first:mt-0">
      {today ? "Hoy" : dayLabel.format(new Date(iso))}, {formatClock(iso)}
    </li>
  );
}

export function ToolsUsed({ tools, steps = [] }: { tools: string[]; steps?: ToolStep[] }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return null;
  const unique = [...new Set(tools)];
  const summary = (
    <>
      <Wrench className="size-3" />
      Usó {unique.slice(0, 4).join(", ")}
      {unique.length > 4 && ` y ${unique.length - 4} más`}
    </>
  );
  if (!steps.length) return <p className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-xs">{summary}</p>;
  return (
    <div className="mb-1.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-xs transition-colors"
      >
        {summary}
        <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ol className="border-l-gray-alpha-400 mt-1.5 ml-1.5 space-y-1 border-l pl-3">
          {steps.map((step, i) => (
            <li key={i} className="text-xs">
              <span className="text-muted-foreground">{step.name}</span>
              {step.detail && <code className="bg-secondary ml-2 rounded px-1.5 py-0.5 font-mono break-all">{step.detail}</code>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Each "Necesito" question's sample answer as a chip; picking one adds "N. answer" to the draft to edit or send. */
export function QuickReplies({ needs, onPick }: { needs: Need[]; onPick: (line: string) => void }) {
  const answerable = needs.filter((n) => n.example);
  if (!answerable.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground text-xs">Responder rápido:</span>
      {answerable.map((n) => (
        <Button key={n.number} variant="outline" size="sm" className="h-auto rounded-full py-1 font-normal whitespace-normal" title={n.question} onClick={() => onPick(`${n.number}. ${n.example}`)}>
          {answerable.length > 1 && <span className="text-muted-foreground">{n.number}.</span>}
          {n.example}
        </Button>
      ))}
    </div>
  );
}

export function RoutinePost({ message, onOpenRoutines }: { message: Extract<ChatMessage, { role: "routine" }>; onOpenRoutines: () => void }) {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={onOpenRoutines}
        className="text-muted-foreground hover:text-foreground mb-1.5 flex w-fit items-center gap-1.5 text-xs transition-colors"
      >
        <CalendarClock className="size-3" />
        Rutina “{message.routine.name}”{message.failed && " falló"}
      </button>
      <Bubble role="assistant" error={message.failed}>
        <Markdown>{message.content}</Markdown>
      </Bubble>
    </div>
  );
}

const ORIGIN_ICON = { group: Users, matrix: Workflow, trigger: Zap } as const;

export function ActivityPost({ message, onOpen }: { message: Extract<ChatMessage, { role: "activity" }>; onOpen: (origin: ActivityOrigin) => void }) {
  const Icon = ORIGIN_ICON[message.origin.kind];
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => onOpen(message.origin)}
        className="text-muted-foreground hover:text-foreground mb-1.5 flex w-fit items-center gap-1.5 text-xs transition-colors"
      >
        <Icon className="size-3" />
        {message.origin.kind === "group" ? `En el ${message.origin.label.replace(/^Grupo/, "grupo")}` : message.origin.label}
      </button>
      <ToolsUsed tools={message.toolsUsed} />
      <Bubble role="assistant">
        <Markdown>{message.content}</Markdown>
      </Bubble>
    </div>
  );
}

export function Bubble({ role, children, error }: { role: "user" | "assistant"; children: React.ReactNode; error?: boolean }) {
  return (
    <div
      className={cn(
        "w-fit rounded-xl px-4 py-2.5 text-[15px] leading-relaxed",
        role === "user" ? "max-w-[min(68ch,85%)]" : "max-w-[min(80ch,94%)]",
        role === "user" ? "bg-primary text-primary-foreground ml-auto rounded-br-sm" : "bg-secondary rounded-bl-sm",
        error && "text-destructive",
      )}
    >
      {children}
    </div>
  );
}


export function LiveTools({ tools }: { tools: ToolRun[] }) {
  if (!tools.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {tools.map((t, i) => (
        <span
          key={i}
          className={cn(
            "inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
            t.state === "running" ? "border-blue-500 text-blue-900" : "border-input text-muted-foreground",
            t.state === "failed" && "border-destructive/40 text-destructive",
          )}
          title={t.preview}
        >
          {t.state === "running" ? <Loader2 className="text-blue-700 size-3 animate-spin" /> : <Wrench className="size-3" />}
          <span className="truncate">{t.name}</span>
        </span>
      ))}
    </div>
  );
}
