import { FileChip, StoredImage } from "@/components/attachments";
import { openAttachment } from "@/lib/attachments";
import { Skeleton } from "@/components/ui/skeleton";
import { useBotFiles } from "@/hooks/queries";

import { formatAgo } from "@/lib/format";

export function FilesTab({ bot }: { bot: string }) {
  const files = useBotFiles(bot);
  if (files.isLoading) return <Skeleton className="h-32" />;
  if (files.isError) return <p className="text-destructive text-sm">{files.error.message}</p>;
  if (!files.data?.length)
    return <p className="text-muted-foreground text-sm">{bot} todavía no te ha entregado archivos. Lo que guarde en /workspace/salida o en sus notas aparece aquí.</p>;
  const images = files.data.filter((f) => f.kind === "image");
  const documents = files.data.filter((f) => f.kind === "file");
  return (
    <div className="space-y-4">
      {images.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {images.map((f) => (
            <StoredImage key={f.path} bot={bot} path={f.path} name={f.name} className="aspect-square w-full object-cover" />
          ))}
        </div>
      )}
      <ul className="space-y-2">
        {documents.map((f) => (
          <li key={f.path}>
            <FileChip name={f.name} detail={`${f.path.split("/")[1]} · ${formatAgo(f.modifiedAt)}`} onClick={() => openAttachment(bot, f)} />
          </li>
        ))}
      </ul>
    </div>
  );
}
