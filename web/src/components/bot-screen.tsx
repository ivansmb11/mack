import RFB from "@novnc/novnc";
import { Hand, Info, Keyboard, KeyRound, Loader2, Maximize2, Monitor, MousePointer2, RotateCw, X } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useScreen, useScreenMutations } from "@/hooks/queries";
import { post, tokenStore } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The canvas only exists while the screen is on, so a dropped stream is always worth retrying. */
const RECONNECT_MS = 2_000;
/** After this long without a picture, offer a manual retry next to the automatic ones. */
const OFFER_RETRY_AFTER_S = 8;

type Link = "connecting" | "live" | "off";

/**
 * noVNC on the bot's screen through Mack's relay. Input reaches the screen only while Iván holds it; the relay
 * enforces that, viewOnly just keeps the cursor honest.
 */
function ScreenCanvas({ bot, control, className }: { bot: string; control: boolean; className?: string }) {
  const target = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const [link, setLinkState] = useState<{ state: Link; since: number }>(() => ({ state: "connecting", since: Date.now() }));
  const setLink = (state: Link) => setLinkState((l) => (l.state === state ? l : { state, since: Date.now() }));
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (link.state === "live") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [link.state]);
  const waitingS = link.state === "live" ? 0 : Math.max(0, Math.round((now - link.since) / 1000));

  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = async () => {
      if (stopped || !target.current) return;
      setLink("connecting");
      try {
        const { ticket } = await post<{ ticket: string }>(`/api/bots/${bot}/screen/ticket`);
        if (stopped || !target.current) return;
        const scheme = location.protocol === "https:" ? "wss" : "ws";
        const session = new RFB(target.current, `${scheme}://${location.host}/api/bots/${encodeURIComponent(bot)}/screen/ws?ticket=${ticket}`, { shared: true });
        session.scaleViewport = true;
        session.resizeSession = false;
        session.background = "transparent";
        session.viewOnly = true;
        session.addEventListener("connect", () => setLink("live"));
        session.addEventListener("disconnect", () => {
          rfb.current = null;
          if (stopped) return;
          setLink("off");
          retry = setTimeout(open, RECONNECT_MS);
        });
        rfb.current = session;
      } catch {
        if (!stopped) retry = setTimeout(open, RECONNECT_MS);
      }
    };
    void open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      rfb.current?.disconnect();
      rfb.current = null;
    };
  }, [bot, attempt]);

  useEffect(() => {
    if (!rfb.current) return;
    rfb.current.viewOnly = !control;
    if (control) rfb.current.focus();
  }, [control, link.state]);

  return (
    <div className={cn("relative overflow-hidden rounded-lg bg-black", control && "ring-2 ring-red-500", className)}>
      <div ref={target} className="h-full w-full" />
      {link.state !== "live" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-white/70">
          {link.state === "connecting" && waitingS < 2 ? (
            <Loader2 className="animate-spin" />
          ) : (
            <span>
              {link.state === "connecting" ? "Conectando" : "Reconectando"}… {waitingS > 0 && `${waitingS} s`}
            </span>
          )}
          {waitingS >= OFFER_RETRY_AFTER_S && (
            <Button size="sm" variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
              <RotateCw />
              Reintentar
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ControlBar({ bot }: { bot: string }) {
  const screen = useScreen(bot);
  const { takeOver, handBack } = useScreenMutations(bot);
  const human = screen.data?.holder === "human";
  return (
    <div className="flex items-center gap-2">
      <span className={cn("flex items-center gap-1.5 text-sm", human ? "text-red-600" : "text-muted-foreground")}>
        {human ? <Hand className="size-4" /> : <MousePointer2 className="size-4" />}
        {human ? "Tú tienes el control" : `${bot} tiene el control`}
      </span>
      {human && (
        <span className="text-muted-foreground flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs" title="La pantalla usa teclado en inglés (EE. UU.): algunos símbolos cambian de lugar">
          <Keyboard className="size-3" />
          Teclado US
        </span>
      )}
      <Button
        size="sm"
        className="ml-auto"
        variant={human ? "outline" : "default"}
        disabled={takeOver.isPending || handBack.isPending}
        onClick={() => (human ? handBack.mutate() : takeOver.mutate())}
      >
        {human ? "Devolver" : "Tomar control"}
      </Button>
    </div>
  );
}

/** The Pantalla tab: what the bot is doing on its own computer, live, with a takeover for logins, 2FA and payments. */
export function ScreenTab({ bot, sandboxed, onAsk }: { bot: string; sandboxed: boolean; onAsk?: () => void }) {
  const screen = useScreen(bot, sandboxed);
  const [expanded, setExpanded] = useState(false);

  if (!sandboxed)
    return (
      <p className="text-muted-foreground text-sm">
        {bot} trabaja en tu Mac, así que no tiene pantalla propia. Cámbialo a "Su propia computadora" en Perfil para verlo trabajar aquí.
      </p>
    );
  if (!screen.data) return <Loader2 className="text-muted-foreground mx-auto mt-10 animate-spin" />;

  const { running, blocker, holder } = screen.data;
  if (!running) return <ScreenOff bot={bot} blocker={blocker} onAsk={onAsk} />;

  return (
    <div className="space-y-3">
      <ControlBar bot={bot} />
      {!expanded && <ScreenCanvas bot={bot} control={holder === "human"} className="aspect-[16/10] w-full" />}
      <Button variant="outline" size="sm" className="w-full" onClick={() => setExpanded(true)}>
        <Maximize2 />
        Ver en grande
      </Button>
      <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
        Para logins, 2FA o CAPTCHA, toma el control.
        <Tooltip>
          <TooltipTrigger aria-label="Cómo funciona tomar el control">
            <Info className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            Mientras tienes el control, {bot} no puede usar su pantalla ni su navegador. Al devolverlo, sigue con la sesión que dejaste abierta.
          </TooltipContent>
        </Tooltip>
      </p>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="flex h-[92vh] max-w-[96vw] flex-col gap-3 p-4 sm:max-w-[96vw]">
          <DialogTitle>Pantalla de {bot}</DialogTitle>
          <ControlBar bot={bot} />
          {expanded && <ScreenCanvas bot={bot} control={holder === "human"} className="min-h-0 flex-1" />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ScreenOff({ bot, blocker, onAsk }: { bot: string; blocker: string | null; onAsk?: () => void }) {
  return (
    <div className="space-y-3 pt-6 text-center">
      <Monitor className="text-muted-foreground mx-auto size-10" />
      <p className="text-sm">La pantalla está apagada.</p>
      <p className="text-muted-foreground text-xs">Se prende sola cuando {bot} usa la compu o el navegador, y se apaga tras 20 minutos sin uso.</p>
      {blocker ? (
        <p className="text-destructive text-xs">{blocker}</p>
      ) : (
        onAsk && (
          <Button size="sm" variant="outline" onClick={onAsk}>
            Pídele que la abra
          </Button>
        )
      )}
    </div>
  );
}

const WIDTH_KEY = "mack.screenPaneWidth";
const MIN_WIDTH = 0.35;
const MAX_WIDTH = 0.75;

/**
 * The bot's screen beside its chat, so Iván can watch and write at once. The divider drags; the share of the
 * window it takes is remembered across bots.
 */
export function ScreenPane({ bot, onClose, onAsk }: { bot: string; onClose: () => void; onAsk: () => void }) {
  const screen = useScreen(bot);
  const [share, setShare] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 0.55);

  const drag = (start: ReactPointerEvent) => {
    start.preventDefault();
    const move = (e: PointerEvent) => setShare(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, 1 - e.clientX / window.innerWidth)));
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      setShare((s) => (localStorage.setItem(WIDTH_KEY, String(s)), s));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  return (
    <aside className="bg-background relative flex shrink-0 flex-col border-l" style={{ width: `${share * 100}%` }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Cambiar el tamaño de la pantalla"
        onPointerDown={drag}
        className="hover:bg-blue-700/40 absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize"
      />
      <div className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <p className="font-medium">Pantalla de {bot}</p>
        <div className="ml-auto flex items-center gap-2">
          {screen.data?.running && <ControlBar bot={bot} />}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Cerrar pantalla">
            <X />
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-3">
        {!screen.data ? (
          <Loader2 className="text-muted-foreground mx-auto mt-10 animate-spin" />
        ) : screen.data.running ? (
          <>
            <ScreenCanvas bot={bot} control={screen.data.holder === "human"} className="min-h-0 flex-1" />
          </>
        ) : (
          <ScreenOff bot={bot} blocker={screen.data.blocker} onAsk={onAsk} />
        )}
      </div>
    </aside>
  );
}

const THUMBNAIL_MS = 3_000;

/** The bot's screen as a small picture, refreshed while shown; null while there's nothing to show. */
function useThumbnail(bot: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    let current: string | null = null;
    const load = async () => {
      try {
        const res = await fetch(`/api/bots/${bot}/screen/thumbnail`, { headers: { authorization: `Bearer ${tokenStore.get() ?? ""}` } });
        if (stopped || res.status !== 200) return;
        const next = URL.createObjectURL(await res.blob());
        if (current) URL.revokeObjectURL(current);
        current = next;
        setUrl(next);
      } catch {
        // A missed frame is fine; the next tick tries again.
      }
    };
    void load();
    const timer = setInterval(load, THUMBNAIL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      if (current) URL.revokeObjectURL(current);
    };
  }, [bot]);
  return url;
}

/** Shown in a live turn once the bot touches its screen, so Iván knows there's something to watch. */
export function ScreenActivity({ bot, onOpen }: { bot: string; onOpen: () => void }) {
  const thumbnail = useThumbnail(bot);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="bg-card hover:bg-accent flex w-fit items-center gap-3 rounded-xl border p-2 pr-4 text-left transition-colors"
    >
      {thumbnail ? (
        <img src={thumbnail} alt={`Pantalla de ${bot}`} className="h-16 w-26 rounded-md border object-cover" />
      ) : (
        <span className="grid h-16 w-26 place-items-center rounded-md border">
          <Monitor className="text-muted-foreground size-5" />
        </span>
      )}
      <span className="text-sm">
        <span className="flex items-center gap-1.5 font-medium">
          <span className="size-2 animate-pulse rounded-full bg-green-600" />
          Usando su pantalla
        </span>
        <span className="text-muted-foreground">Ver en vivo</span>
      </span>
    </button>
  );
}

/**
 * When the bot ends a reply asking for a login, 2FA, CAPTCHA or payment, the takeover lives right there in the chat:
 * take control (opening the screen), do the step, then hand back and tell it to continue in one click.
 */
export function TakeoverCard({ bot, reason, onOpenScreen, onContinue }: { bot: string; reason: string; onOpenScreen: () => void; onContinue: () => void }) {
  const screen = useScreen(bot);
  const { takeOver, handBack } = useScreenMutations(bot);
  const human = screen.data?.holder === "human";
  const busy = takeOver.isPending || handBack.isPending;
  return (
    <div className="border-amber-400 bg-amber-100 max-w-[min(68ch,85%)] rounded-xl border p-4" role="alert">
      <p className="flex items-center gap-2 font-medium">
        <KeyRound className="text-amber-900 size-4" />
        {bot} necesita que tomes el control
      </p>
      <p className="text-muted-foreground mt-1 text-sm">{reason}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {human ? (
          <Button size="sm" disabled={busy} onClick={() => handBack.mutate(undefined, { onSuccess: onContinue })}>
            {busy && <Loader2 className="animate-spin" />}
            Listo, que siga
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => (onOpenScreen(), takeOver.mutate())}>
            {busy && <Loader2 className="animate-spin" />}
            Tomar control
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onOpenScreen}>
          Ver pantalla
        </Button>
      </div>
    </div>
  );
}
