import type { ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pb-6">
      <div className="max-w-[64ch]">
        <h1>{title}</h1>
        <p className="text-muted-foreground mt-1">{description}</p>
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, description, children, actions, className }: { title?: string; description?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={cn("bg-card rounded-lg border p-5", className)}>
      {(title || actions) && (
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p className="text-muted-foreground mt-0.5 text-sm">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground bg-muted/50 rounded-md px-4 py-8 text-center text-sm">{children}</div>;
}

/** A query that failed: says what didn't load and why, with a retry, instead of passing for an empty list. */
export function LoadError({ what, error, onRetry }: { what: string; error: Error | null; onRetry: () => void }) {
  return (
    <div role="alert" className="bg-destructive/5 text-destructive flex flex-wrap items-center justify-between gap-3 rounded-md px-4 py-3 text-sm">
      <span className="min-w-0">
        No pude cargar {what}
        {error?.message && <span className="text-muted-foreground block truncate text-xs">{error.message}</span>}
      </span>
      <Button size="sm" variant="outline" onClick={onRetry}>
        <RotateCw />
        Reintentar
      </Button>
    </div>
  );
}
