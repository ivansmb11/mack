import { type ClipboardEvent, type DragEvent, useState } from "react";
import { toast } from "sonner";
import { MAX_ATTACHMENTS, type PendingAttachment, prepareAttachment } from "@/lib/attachments";

/** Files waiting to go with the next message: picked, pasted or dropped, with their previews. */
export function useDraftAttachments() {
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [dragging, setDragging] = useState(false);

  async function attach(files: Iterable<File>) {
    const list = [...files];
    if (!list.length) return;
    if (pending.length + list.length > MAX_ATTACHMENTS) {
      toast.error(`Máximo ${MAX_ATTACHMENTS} adjuntos por mensaje.`);
      return;
    }
    const results = await Promise.allSettled(list.map(prepareAttachment));
    for (const r of results) if (r.status === "rejected") toast.error((r.reason as Error).message);
    setPending((p) => [...p, ...results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))]);
  }

  function unattach(id: string) {
    setPending((p) => {
      const gone = p.find((a) => a.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return p.filter((a) => a.id !== id);
    });
  }

  /** Hands the files over to a message being sent; their previews stay alive for its bubble. */
  function take(): PendingAttachment[] {
    const taken = pending;
    setPending([]);
    return taken;
  }

  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    attach(files);
  };

  const dropZone = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      attach(e.dataTransfer.files);
    },
  };

  return { pending, attach, unattach, take, onPaste, dragging, dropZone };
}
