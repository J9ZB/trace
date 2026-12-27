import type { ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { tr } from "@/lib/i18n";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line bg-bg px-6 py-4">
      <div className="min-w-72 flex-1">
        <h1 className="title text-[34px]">{title}</h1>
        {subtitle && <div className="mt-1.5 text-[13px] text-pretty text-muted">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Section({ title, actions, children, className = "" }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      <div className="flex min-h-11 items-center gap-3 px-4 pt-1.5">
        <h2 className="flex-1 text-[15px] font-semibold">{title}</h2>
        {actions}
      </div>
      <div className="px-4 pt-2 pb-4">{children}</div>
    </section>
  );
}

export function ProgressBar({ value, className = "", tone = "accent" }: { value: number; className?: string; tone?: "accent" | "danger" | "muted" }) {
  const color = tone === "danger" ? "bg-danger" : tone === "muted" ? "bg-faint" : "bg-accent";
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-raised ${className}`} role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full ${color} transition-[width] duration-200`} style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

export function Loading({ label = tr("Loading…") }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 p-6 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="m-4 flex items-start gap-3 rounded-lg border border-danger/40 bg-danger/10 p-4 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <div className="flex-1">
        <div className="font-medium text-danger">{tr("Something went wrong")}</div>
        <div className="mt-1 text-muted">{error instanceof Error ? error.message : String(error)}</div>
      </div>
      {onRetry && (
        <button className="btn btn-sm" onClick={onRetry}>
          {tr("Retry")}
        </button>
      )}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      {icon && <div className="mb-3 text-faint">{icon}</div>}
      <div className="title text-[32px]">{title}</div>
      {body && <div className="mt-2.5 max-w-md text-[14px] leading-relaxed text-muted">{body}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className="font-display text-[34px] leading-none font-bold whitespace-nowrap tabular-nums">{value}</div>
      <div className="mt-1.5 text-[13px] text-muted">{label}</div>
      {hint && <div className="mt-0.5 max-w-60 text-xs text-faint">{hint}</div>}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  );
}
