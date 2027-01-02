import { useUi } from "@/lib/stores";
import { useCurrentCase } from "@/lib/queries";
import { localTimeZone, offsetLabel, type TzMode } from "@/lib/time";
import { tr, tx } from "@/lib/i18n";

export function TzToggle() {
  const mode = useUi((s) => s.tzMode);
  const setMode = useUi((s) => s.setTzMode);
  const clock = useUi((s) => s.clock);
  const setClock = useUi((s) => s.setClock);
  const { data } = useCurrentCase();
  const now = new Date();
  const opts: { mode: TzMode; label: string; zone: string }[] = [
    { mode: "utc", label: "UTC", zone: "UTC" },
    { mode: "case", label: tr("Project"), zone: data?.timezone_default || "UTC" },
    { mode: "local", label: "PC", zone: localTimeZone() },
  ];
  const active = opts.find((o) => o.mode === mode) ?? opts[0];
  return (
    <div className="flex shrink-0 items-center gap-2 text-xs text-lamp-ink">
      <span className="hidden max-w-72 truncate ps-2 xl:inline" data-testid="tz-label">
        {tx("Times in {0} · {1}", active.zone, offsetLabel(now, active.zone))}
      </span>
      <div className="flex rounded-md bg-lamp p-0.5" role="radiogroup" aria-label={tr("Display timezone")}>
        {opts.map((o) => (
          <button
            key={o.mode}
            role="radio"
            aria-checked={mode === o.mode}
            onClick={() => setMode(o.mode)}
            title={`${o.zone} (${offsetLabel(now, o.zone)})`}
            className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
              mode === o.mode ? "bg-fg text-lamp-deep" : "text-lamp-ink hover:text-fg"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <button onClick={() => setClock(clock === "24" ? "12" : "24")} title={clock === "24" ? tr("Show times as 7:30 PM") : tr("Show times as 19:30")} data-testid="clock-toggle" className="rounded-md bg-lamp px-2 py-1.5 text-xs font-medium hover:text-fg">
        {clock === "24" ? tr("24 h") : tr("12 h")}
      </button>
    </div>
  );
}
