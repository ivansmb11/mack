import RFB from "@novnc/novnc";
import { Hand, Loader2, Maximize2, Monitor, MousePointer2, Power } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useScreen, useScreenMutations } from "@/hooks/queries";
import { post } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The canvas only exists while the screen is on, so a dropped stream is always worth retrying. */
const RECONNECT_MS = 2_000;

type Link = "connecting" | "live" | "off";

/**
 * noVNC on the bot's screen through Mack's relay. Input reaches the screen only while Iván holds it; the relay
 * enforces that, viewOnly just keeps the cursor honest.
 */
function ScreenCanvas({ bot, control, className }: { bot: string; control: boolean; className?: string }) {
  const target = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const [link, setLink] = useState<Link>("connecting");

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
  }, [bot]);

  useEffect(() => {
    if (!rfb.current) return;
    rfb.current.viewOnly = !control;
    if (control) rfb.current.focus();
  }, [control, link]);

  return (
    <div className={cn("relative overflow-hidden rounded-lg bg-black", control && "ring-2 ring-red-500", className)}>
      <div ref={target} className="h-full w-full" />
      {link !== "live" && (
        <div className="absolute inset-0 grid place-items-center text-sm text-white/70">
          {link === "connecting" ? <Loader2 className="animate-spin" /> : "Reconectando…"}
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
export function ScreenTab({ bot, sandboxed }: { bot: string; sandboxed: boolean }) {
  const screen = useScreen(bot, sandboxed);
  const { start } = useScreenMutations(bot);
  const [expanded, setExpanded] = useState(false);

  if (!sandboxed)
    return (
      <p className="text-muted-foreground text-sm">
        {bot} trabaja en tu Mac, así que no tiene pantalla propia. Cámbialo a "Su propia computadora" en Perfil para verlo trabajar aquí.
      </p>
    );
  if (!screen.data) return <Loader2 className="text-muted-foreground mx-auto mt-10 animate-spin" />;

  const { running, blocker, holder } = screen.data;
  if (!running)
    return (
      <div className="space-y-3 pt-6 text-center">
        <Monitor className="text-muted-foreground mx-auto size-10" />
        <p className="text-sm">La pantalla está apagada.</p>
        <p className="text-muted-foreground text-xs">Se prende sola cuando {bot} usa la compu o el navegador, y se apaga tras 20 minutos sin uso.</p>
        {blocker ? (
          <p className="text-destructive text-xs">{blocker}</p>
        ) : (
          <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? <Loader2 className="animate-spin" /> : <Power />}
            Prender pantalla
          </Button>
        )}
      </div>
    );

  return (
    <div className="space-y-3">
      <ControlBar bot={bot} />
      {!expanded && <ScreenCanvas bot={bot} control={holder === "human"} className="aspect-[16/10] w-full" />}
      <Button variant="outline" size="sm" className="w-full" onClick={() => setExpanded(true)}>
        <Maximize2 />
        Ver en grande
      </Button>
      <p className="text-muted-foreground text-xs">
        Toma el control para iniciar sesión, pasar un 2FA o CAPTCHA; al devolverlo, {bot} sigue con la sesión que dejaste abierta. Escribe con teclado en
        inglés (EE. UU.): la pantalla usa ese layout.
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
