import { NavLink, useNavigate } from "react-router-dom";
import { Briefcase, Command, Wifi, WifiOff } from "lucide-react";
import { visibleNav, BUILT_PHASE } from "./nav";
import { useCurrentCase } from "@/lib/queries";
import { useJobs, useUi } from "@/lib/stores";
import { TzToggle } from "@/components/TzToggle";
import { AnalysisStatus } from "@/components/AnalysisStatus";
import { plural } from "@/lib/format";

declare const __APP_VERSION__: string | undefined;

export function Sidebar() {
  const { data: current } = useCurrentCase();
  const navigate = useNavigate();
  const connected = useJobs((s) => s.connected);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel">
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-center gap-2">
          <img src="/trace.svg" alt="" className="h-7 w-7" />
          <div className="text-[17px] font-semibold tracking-tight">Trace</div>
        </div>
        <div className="mt-1 text-[11px] leading-snug text-faint">Social media evidence collection &amp; analysis</div>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-1" aria-label="Main">
        {visibleNav().map((item) => {
          const future = item.phase > BUILT_PHASE;
          const disabled = item.needsCase && !current;
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              title={future ? `${item.description} — coming in phase ${item.phase}` : item.description}
              className={({ isActive }) =>
                [
                  "group mb-0.5 flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
                  isActive ? "bg-accent/12 text-accent" : "text-muted hover:bg-raised hover:text-fg",
                  future || disabled ? "opacity-55" : "",
                ].join(" ")
              }
            >
              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              <span className="flex-1 truncate">{item.label}</span>
              {future && <span className="chip bg-raised text-[10px] text-faint">P{item.phase}</span>}
            </NavLink>
          );
        })}
      </nav>

      <div className="space-y-2 border-t border-line p-3">
        <button
          onClick={() => navigate("/cases")}
          className="flex w-full items-center gap-2.5 rounded-md border border-line bg-bg px-2.5 py-2 text-left hover:border-line-strong"
          data-testid="current-case-button"
        >
          <Briefcase className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.8} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{current ? current.name : "No case open"}</div>
            <div className="truncate text-[11px] text-faint">
              {current ? plural(current.evidence_count, "evidence item") : "Open or create a case"}
            </div>
          </div>
        </button>
        {current && <AnalysisStatus />}
        <TzToggle />
        <div className="flex items-center justify-between text-[11px] text-faint">
          <button className="flex items-center gap-1 hover:text-fg" onClick={() => setPaletteOpen(true)}>
            <Command className="h-3 w-3" /> Ctrl+K
          </button>
          <span className="flex items-center gap-1" title={connected ? "Live updates connected" : "Reconnecting to backend…"}>
            {connected ? <Wifi className="h-3 w-3 text-ok" /> : <WifiOff className="h-3 w-3 text-warn" />}
            v{typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.1.0"}
            {import.meta.env.DEV && <span className="text-warn">dev</span>}
          </span>
        </div>
      </div>
    </aside>
  );
}
