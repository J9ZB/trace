import { useUi } from "@/lib/stores";
import { useCurrentCase } from "@/lib/queries";
import { localTimeZone, offsetLabel, type TzMode } from "@/lib/time";

export function TzToggle() {
  const mode = useUi((s) => s.tzMode);
  const setMode = useUi((s) => s.setTzMode);
  const { data } = useCurrentCase();
  const now = new Date();
  const opts: { mode: TzMode; label: string; zone: string }[] = [
    { mode: "utc", label: "UTC", zone: "UTC" },
    { mode: "case", label: "Case", zone: data?.timezone_default || "UTC" },
    { mode: "local", label: "PC", zone: localTimeZone() },
  ];
  const active = opts.find((o) => o.mode === mode) ?? opts[0];
  return (
    <div>
      <div className="flex rounded-md border border-line bg-bg p-0.5" role="radiogroup" aria-label="Display timezone">
        {opts.map((o) => (
          <button
            key={o.mode}
            role="radio"
            aria-checked={mode === o.mode}
            onClick={() => setMode(o.mode)}
            title={`${o.zone} (${offsetLabel(now, o.zone)})`}
            className={`flex-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              mode === o.mode ? "bg-raised text-accent" : "text-faint hover:text-fg"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <div className="mt-1 truncate text-center text-[10px] text-faint" data-testid="tz-label">
        Times shown in {active.zone} · {offsetLabel(now, active.zone)}
      </div>
    </div>
  );
}
