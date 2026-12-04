import { X } from "lucide-react";
import { ScreenTab } from "@/components/bot-screen";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EvalsTab } from "@/views/panel/evals-tab";
import { useBotProfile } from "@/hooks/queries";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ProfileTab } from "@/views/panel/profile-tab";
import { FilesTab } from "@/views/panel/files-tab";
import { RoutinesTab } from "@/views/panel/routines-tab";
import { TriggersTab } from "@/views/panel/triggers-tab";
import { ConnectionsTab } from "@/views/panel/connections-tab";

export type PanelTab = "perfil" | "pantalla" | "archivos" | "rutinas" | "eventos" | "conexiones" | "evals";

function PanelBody({ name, tab, onTabChange, onAskScreen }: { name: string; tab: PanelTab; onTabChange: (t: PanelTab | null) => void; onAskScreen?: () => void }) {
  const profile = useBotProfile(name);
  return (
    <Tabs value={tab} onValueChange={(v) => onTabChange(v as PanelTab)} className="flex h-full flex-col gap-0">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        {/* Seven tabs don't fit in 384 px: they scroll, and the fade says there's more. */}
        <div className="min-w-0 flex-1 overflow-x-auto [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none]">
        <TabsList>
          <TabsTrigger value="perfil">Perfil</TabsTrigger>
          <TabsTrigger value="pantalla">Pantalla</TabsTrigger>
          <TabsTrigger value="archivos">Archivos</TabsTrigger>
          <TabsTrigger value="rutinas">Rutinas</TabsTrigger>
          <TabsTrigger value="eventos">Eventos</TabsTrigger>
          <TabsTrigger value="conexiones">Conexiones</TabsTrigger>
          <TabsTrigger value="evals">Evals</TabsTrigger>
        </TabsList>
        </div>
        <Button variant="ghost" size="icon" className="shrink-0" onClick={() => onTabChange(null)} aria-label="Cerrar panel">
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <TabsContent value="perfil">
          {profile.data ? <ProfileTab key={name} profile={profile.data} /> : <Skeleton className="h-64" />}
        </TabsContent>
        <TabsContent value="pantalla">
          {profile.data ? <ScreenTab key={name} bot={name} sandboxed={profile.data.computer === "sandbox"} onAsk={onAskScreen} /> : <Skeleton className="h-64" />}
        </TabsContent>
        <TabsContent value="archivos">
          <FilesTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="rutinas">
          <RoutinesTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="eventos">
          <TriggersTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="conexiones">
          <ConnectionsTab key={name} bot={name} />
        </TabsContent>
        <TabsContent value="evals">
          <EvalsTab key={name} bot={name} />
        </TabsContent>
      </div>
    </Tabs>
  );
}

/** Docked beside the chat on wide screens, a sheet on narrow ones. */
export function BotPanel({
  name,
  tab,
  onTabChange,
  onAskScreen,
}: {
  name: string;
  tab: PanelTab | null;
  onTabChange: (t: PanelTab | null) => void;
  onAskScreen?: () => void;
}) {
  const wide = useMediaQuery("(min-width: 1180px)");
  if (wide)
    return tab ? (
      <aside className="bg-background w-96 shrink-0 border-l">
        <PanelBody name={name} tab={tab} onTabChange={onTabChange} onAskScreen={onAskScreen} />
      </aside>
    ) : null;
  return (
    <Sheet open={tab !== null} onOpenChange={(o) => !o && onTabChange(null)}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-md [&>button:last-child]:hidden">
        <SheetTitle className="sr-only">Perfil de {name}</SheetTitle>
        {tab && <PanelBody name={name} tab={tab} onTabChange={onTabChange} onAskScreen={onAskScreen} />}
      </SheetContent>
    </Sheet>
  );
}
