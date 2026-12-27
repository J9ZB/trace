import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useToasts } from "@/lib/stores";
import { tr } from "@/lib/i18n";

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed end-4 bottom-15 z-50 flex w-80 flex-col gap-2" aria-live="polite" data-testid="toaster">
      {toasts.map((t) => {
        const Icon = t.kind === "success" ? CheckCircle2 : t.kind === "error" ? XCircle : Info;
        const color = t.kind === "success" ? "text-ok" : t.kind === "error" ? "text-danger" : "text-muted";
        return (
          <div key={t.id} className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-line-strong bg-raised p-3 shadow-xl shadow-black/40">
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{t.title}</div>
              {t.body && <div className="mt-0.5 break-words text-xs text-muted">{t.body}</div>}
              {t.action && <button className="btn btn-sm mt-2" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
            </div>
            <button className="text-faint hover:text-fg" onClick={() => dismiss(t.id)} aria-label={tr("Dismiss")}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
