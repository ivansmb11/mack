import { ArrowUp, CalendarClock, Monitor, PanelRight, Paperclip, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, Fragment, useEffect, useRef, useState } from "react";
import { MessageAttachments, PendingAttachments } from "@/components/attachments";
import { BotAvatar } from "@/components/bot-avatar";
import { TypingBubble } from "@/components/chat/typing-bubble";
import { Markdown } from "@/components/markdown";
import { StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useBotMessages, useBots, useHealth, usePendingApprovals } from "@/hooks/queries";
import type { ActivityOrigin, ChatMessage } from "@/lib/types";
import { dayKey, enterAnimation, messageGap } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { BotPanel, type PanelTab } from "@/views/bot-panel";
import { ScreenActivity, ScreenPane, TakeoverCard } from "@/components/bot-screen";
import { splitTakeover, usesScreen } from "@/lib/screen";
import { readNeeds } from "@/lib/needs";
import { useMediaQuery } from "@/hooks/use-media-query";
import { toHash } from "@/hooks/use-hash-route";
import { ApprovalCard } from "@/components/chat/approval-card";
import { ActivityPost, Bubble, DaySeparator, LiveTools, QuickReplies, RoutinePost, ToolsUsed } from "@/components/chat/messages";
import { useChatTurn } from "@/hooks/use-chat-turn";
import { useDraftAttachments } from "@/hooks/use-draft-attachments";
import { faceState } from "@/lib/chat-turn";

const MACK_SUGGESTIONS = ["¿Qué bots tengo y cuál conviene crear?", "¿Cuánto llevo gastado este mes?", "Arma un grupo con finanzas y dev para planear la semana"];
const BOT_SUGGESTIONS = ["¿Qué puedes hacer por mí?", "Ponte una rutina diaria a las 8:00 con lo más importante", "¿Qué recuerdas de mí?"];

export function BotChatView({ name }: { name: string }) {
  const bots = useBots();
  const health = useHealth();
  const { live, streaming, send: sendTurn, stop, approvalAnswered } = useChatTurn(name);
  const pendingApprovals = usePendingApprovals(name);
  const background = (pendingApprovals.data ?? []).filter((a) => a.runId !== live?.runId);
  const messages = useBotMessages(name, { poll: live === null });
  const bot = bots.data?.find((b) => b.name === name);
  const up = health.data?.find((h) => h.agent === name)?.up;

  const [draft, setDraft] = useState("");
  const { pending, attach, unattach, take, onPaste, dragging, dropZone } = useDraftAttachments();
  const picker = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const wide = useMediaQuery("(min-width: 1180px)");
  const [screenOpen, setScreenOpen] = useState(false);
  const screenAutoOpened = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);

  /** Wide screens get the screen beside the chat; narrow ones its tab in the panel sheet. */
  const openScreen = () => {
    if (!wide) return setPanel("pantalla");
    setPanel(null);
    setScreenOpen(true);
  };

  const askForScreen = () => void send("Abre tu pantalla con computer_use para que pueda verte trabajar.");

  const touchedScreen = live?.tools.some((t) => usesScreen(t.name)) ?? false;
  useEffect(() => {
    if (!live) screenAutoOpened.current = false;
    // Once per turn: if Iván closes it mid-turn, it stays closed.
    else if (touchedScreen && !screenAutoOpened.current) {
      screenAutoOpened.current = true;
      if (wide && !screenOpen) {
        setPanel(null);
        setScreenOpen(true);
      }
    }
  }, [live, touchedScreen, wide, screenOpen]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.data, live]);

  async function send(text: string) {
    const message = text.trim();
    if (!message && !pending.length) return;
    setDraft("");
    await sendTurn(message, take());
  }

  function openOrigin(origin: ActivityOrigin) {
    if (origin.kind === "group" && origin.id) window.location.hash = toHash({ view: "group", id: origin.id });
    else if (origin.kind === "trigger") setPanel("eventos");
    else window.location.hash = toHash({ view: "bot", name: "mack" });
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  };

  const history: ChatMessage[] = live ? (messages.data ?? []).slice(0, live.historyCount) : (messages.data ?? []);
  const empty = !messages.isLoading && history.length === 0 && !live;
  const suggestions = name === "mack" ? MACK_SUGGESTIONS : BOT_SUGGESTIONS;

  return (
    <div className="flex min-w-0 flex-1">
      <section
        className="relative flex min-w-0 flex-1 flex-col"
        {...dropZone}
      >
        {dragging && (
          <div className="bg-blue-100/90 border-blue-700 text-blue-900 pointer-events-none absolute inset-3 z-10 grid place-items-center rounded-xl border-2 border-dashed">
            <p className="text-lg">Suelta para adjuntarlo a {name}</p>
          </div>
        )}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4">
          <div className="w-28" />
          <button
            onClick={() => setPanel(panel === "perfil" ? null : "perfil")}
            className="hover:bg-accent flex min-w-0 items-center gap-2 rounded-full border px-3 py-1 transition-colors"
          >
            <BotAvatar name={name} avatar={bot?.avatar} color={bot?.color} size={24} state={faceState(live)} />
            <span className="truncate font-medium">{name}</span>
            <StatusDot up={up} />
          </button>
          <div className="flex w-28 justify-end gap-1">
            {bot?.computer === "sandbox" && (
              <Button variant="ghost" size="icon" aria-label="Pantalla" title="Ver su pantalla" aria-pressed={screenOpen || panel === "pantalla"} onClick={() => (screenOpen ? setScreenOpen(false) : panel === "pantalla" ? setPanel(null) : openScreen())}>
                <Monitor />
              </Button>
            )}
            <Button variant="ghost" size="icon" title="Rutinas" aria-label="Rutinas" aria-pressed={panel === "rutinas"} onClick={() => setPanel(panel === "rutinas" ? null : "rutinas")}>
              <CalendarClock />
            </Button>
            <Button variant="ghost" size="icon" title="Perfil y ajustes" aria-label="Perfil" aria-pressed={panel === "perfil"} onClick={() => setPanel(panel === "perfil" ? null : "perfil")}>
              <PanelRight />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6" aria-live="polite">
          {messages.isLoading ? (
            <div className="mx-auto max-w-3xl space-y-4">
              <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
              <Skeleton className="h-24 w-2/3 rounded-xl" />
            </div>
          ) : messages.isError ? (
            <p className="text-muted-foreground mx-auto max-w-md pt-20 text-center">
              No pude leer el chat de {name}: {messages.error.message}. Si está estacionado, reactívalo desde su perfil.
            </p>
          ) : empty ? (
            <div className="mx-auto flex max-w-md flex-col items-center gap-4 pt-[12vh] text-center">
              <BotAvatar name={name} avatar={bot?.avatar} color={bot?.color} size={96} live />
              <div>
                <h1 className="text-2xl">{name}</h1>
                <p className="text-muted-foreground mt-1">{bot?.description}</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                {suggestions.map((s) => (
                  <Button key={s} variant="outline" size="sm" className="h-auto rounded-full py-1.5 font-normal whitespace-normal" onClick={() => send(s)}>
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <ol className="mx-auto flex max-w-3xl flex-col">
              {history.map((m, i) => {
                const prev = history[i - 1];
                const { content: shown, takeover } = m.role === "assistant" ? splitTakeover(m.content) : { content: m.content, takeover: null };
                const pendingTakeover = takeover && !live && i === history.length - 1 && bot?.computer === "sandbox" ? takeover : null;
                const newDay = !prev || dayKey(prev.at) !== dayKey(m.at);
                const sameAuthor = !newDay && prev.role === m.role && m.role !== "routine" && m.role !== "activity";
                return (
                  <Fragment key={m.id}>
                    {newDay && <DaySeparator iso={m.at} />}
                    <li className={cn("flex flex-col gap-1.5", messageGap(newDay, sameAuthor))}>
                      {m.role === "routine" ? (
                        <RoutinePost message={m} onOpenRoutines={() => setPanel("rutinas")} />
                      ) : m.role === "activity" ? (
                        <ActivityPost message={m} onOpen={openOrigin} />
                      ) : (
                        <>
                          {m.role === "assistant" && <ToolsUsed tools={m.toolsUsed} steps={m.toolSteps} />}
                          {m.role === "user" && <MessageAttachments bot={name} items={m.attachments} />}
                          {shown && (
                            <Bubble role={m.role}>{m.role === "assistant" ? <Markdown>{shown}</Markdown> : <span className="whitespace-pre-wrap">{shown}</span>}</Bubble>
                          )}
                          {m.role === "assistant" && <MessageAttachments bot={name} items={m.attachments} align="start" />}
                          {m.role === "assistant" && !live && i === history.length - 1 && (
                            <QuickReplies needs={readNeeds(shown)} onPick={(line) => setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${line}` : line))} />
                          )}
                          {pendingTakeover && (
                            <TakeoverCard bot={name} reason={pendingTakeover} onOpenScreen={openScreen} onContinue={() => send("Listo, ya lo hice. Sigue.")} />
                          )}
                        </>
                      )}
                    </li>
                  </Fragment>
                );
              })}
              {live && (
                <>
                  <li className={cn("flex flex-col gap-1.5", messageGap(history.length === 0, history.at(-1)?.role === "user"), enterAnimation)}>
                    <PendingAttachments items={live.attachments} className="justify-end" />
                    {live.user && (
                      <Bubble role="user">
                        <span className="whitespace-pre-wrap">{live.user}</span>
                      </Bubble>
                    )}
                  </li>
                  <li className={cn("mt-5 flex flex-col gap-2", enterAnimation)}>
                    <LiveTools tools={live.tools} />
                    {touchedScreen && bot?.computer === "sandbox" && <ScreenActivity bot={name} onOpen={openScreen} />}
                    {live.approval && <ApprovalCard approval={live.approval} bot={name} onAnswered={approvalAnswered} />}
                    {(live.reply || live.error) && (
                      <Bubble role="assistant" error={Boolean(live.error)}>
                        {live.error ? live.error : <Markdown>{splitTakeover(live.reply).content}</Markdown>}
                      </Bubble>
                    )}
                    {!live.reply && !live.error && !live.approval && (
                      <div role="status" className="flex items-end gap-2">
                        <TypingBubble />
                        <span className="text-muted-foreground text-label-12 pb-1">
                          {live.waitingFor
                            ? `${name} termina "${live.waitingFor}" y sigue contigo`
                            : `${name} está ${live.tools.some((t) => t.state === "running") ? "trabajando" : "pensando"}`}
                        </span>
                      </div>
                    )}
                  </li>
                </>
              )}
            </ol>
          )}
          <div ref={bottom} />
        </div>

        {background.length > 0 && (
          <ul className="mx-auto w-full max-w-3xl space-y-2 px-4 pb-2" aria-label="Permisos pendientes de otras tareas">
            {background.map((a) => (
              <li key={a.runId}>
                <ApprovalCard approval={a} bot={name} during={a.during} onAnswered={() => pendingApprovals.refetch()} />
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={onSubmit} className="px-4 pt-1 pb-4">
          <div className="bg-card mx-auto flex max-w-3xl flex-wrap items-end gap-2 rounded-3xl border p-1.5 transition-[border-color,box-shadow] duration-150 focus-within:border-gray-alpha-600 focus-within:shadow-[0_0_0_4px_var(--ds-gray-alpha-200)]">
            <PendingAttachments items={pending} onRemove={unattach} className="w-full px-2.5 pt-2" />
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attach(e.target.files ?? []);
                e.target.value = "";
              }}
            />
            <Button type="button" size="icon" variant="ghost" className="rounded-full" onClick={() => picker.current?.click()} aria-label="Adjuntar imágenes o archivos">
              <Paperclip />
            </Button>
            <Textarea
              onPaste={onPaste}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={`Escríbele a ${name}`}
              rows={1}
              className="max-h-48 min-h-10 flex-1 resize-none border-0 bg-transparent px-0 py-2.5 shadow-none focus-visible:shadow-none dark:bg-transparent"
              aria-label={`Mensaje para ${name}`}
            />
            {streaming && !draft.trim() && !pending.length ? (
              <Button type="button" size="icon" variant="secondary" className="rounded-full" onClick={stop} aria-label="Detener">
                <Square />
              </Button>
            ) : (
              <Button type="submit" size="icon" className="rounded-full" disabled={!draft.trim() && !pending.length} aria-label={streaming ? "Interrumpir y enviar" : "Enviar"} title={streaming ? "Detiene lo que está haciendo y le manda esto" : undefined}>
                <ArrowUp />
              </Button>
            )}
          </div>
        </form>
      </section>

      {wide && screenOpen && (
        <ScreenPane bot={name} onClose={() => setScreenOpen(false)} onAsk={askForScreen} />
      )}
      <BotPanel name={name} tab={panel} onTabChange={(t) => (t && setScreenOpen(false), setPanel(t))} onAskScreen={askForScreen} />
    </div>
  );
}
