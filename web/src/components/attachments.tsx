import { useQuery } from "@tanstack/react-query";
import { Download, FileText, ImageOff, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { type PendingAttachment, fetchAttachment, formatBytes, openAttachment } from "@/lib/attachments";
import type { ChatAttachment } from "@/lib/types";
import { cn } from "@/lib/utils";

export function FileChip({ name, detail, onClick, onRemove }: { name: string; detail?: string; onClick?: () => void; onRemove?: () => void }) {
  return (
    <span className="bg-background flex max-w-60 items-center gap-2 rounded-lg border py-1.5 pr-2 pl-2.5 text-sm">
      <FileText className="text-muted-foreground size-4 shrink-0" />
      <button type="button" onClick={onClick} disabled={!onClick} className="min-w-0 text-left enabled:hover:underline">
        <span className="block truncate">{name}</span>
        {detail && <span className="text-muted-foreground block text-xs">{detail}</span>}
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Quitar ${name}`} className="text-muted-foreground hover:text-foreground ml-auto">
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

/** What's about to be sent, above the composer (removable) or inside the live turn's bubble (read-only). */
export function PendingAttachments({ items, onRemove, className }: { items: PendingAttachment[]; onRemove?: (id: string) => void; className?: string }) {
  if (!items.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {items.map((a) =>
        a.preview ? (
          <span key={a.id} className="relative">
            <img src={a.preview} alt={a.name} className="size-16 rounded-lg border object-cover" />
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(a.id)}
                aria-label={`Quitar ${a.name}`}
                className="bg-background absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border"
              >
                <X className="size-3" />
              </button>
            )}
          </span>
        ) : (
          <FileChip key={a.id} name={a.name} detail={formatBytes(a.size)} onRemove={onRemove && (() => onRemove(a.id))} />
        ),
      )}
    </div>
  );
}

export function StoredImage({ bot, path, name = "Imagen adjunta", className }: { bot: string; path: string; name?: string; className?: string }) {
  const image = useQuery({
    queryKey: ["attachment", bot, path],
    queryFn: async () => URL.createObjectURL(await fetchAttachment(bot, path)),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
  if (image.isError)
    return (
      <span className="text-muted-foreground flex size-24 items-center justify-center rounded-lg border" title={image.error.message}>
        <ImageOff className="size-5" />
      </span>
    );
  if (!image.data) return <span className="bg-muted block size-24 animate-pulse rounded-lg" />;
  return <ImageViewer src={image.data} name={name} className={className} />;
}

/** A picture that opens full size over the page, with a way to save it. */
function ImageViewer({ src, name, className }: { src: string; name: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="cursor-zoom-in" aria-label={`Ver ${name} en grande`}>
        <img src={src} alt={name} className={cn("max-h-64 max-w-full rounded-lg border object-contain", className)} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[94vh] max-w-[94vw] flex-col gap-3 p-4 sm:max-w-[94vw]">
          <div className="flex items-center gap-2 pr-8">
            <DialogTitle className="truncate text-base">{name}</DialogTitle>
            <Button asChild size="sm" variant="outline" className="ml-auto">
              <a href={src} download={name}>
                <Download />
                Guardar
              </a>
            </Button>
          </div>
          <img src={src} alt={name} className="min-h-0 flex-1 object-contain" />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function MessageAttachments({ bot, items, align = "end" }: { bot: string; items: ChatAttachment[]; align?: "start" | "end" }) {
  if (!items?.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", align === "end" ? "justify-end" : "justify-start")}>
      {items.map((a) =>
        a.kind === "image" ? <StoredImage key={a.path} bot={bot} path={a.path} name={a.name} /> : <FileChip key={a.path} name={a.name} onClick={() => openAttachment(bot, a)} />,
      )}
    </div>
  );
}
