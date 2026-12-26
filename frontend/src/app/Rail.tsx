import { NavLink, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Clock, Pin } from "lucide-react";
import { BUILT_PHASE, digitFor, visibleNav } from "./nav";
import { usePins } from "@/features/pinned/pins";
import { get } from "@/lib/api";
import { useCurrentCase } from "@/lib/queries";
import { useUi } from "@/lib/stores";

/** The menu. Narrow on purpose: every pixel it gives up goes to the evidence. */
export function Rail() {
  const { data: current } = useCurrentCase();
  return (
    <aside className="flex w-[88px] shrink-0 flex-col bg-lamp-deep">
      <div className="flex h-14 shrink-0 items-center justify-center">
        <span className="font-display text-[27px] leading-none font-black text-fg">Trace</span>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2 pl-1.5 [scrollbar-width:none]!" aria-label="Main">
        {visibleNav().map((item) => {
          const future = item.phase > BUILT_PHASE;
          const dim = future || (item.needsCase && !current);
          const digit = digitFor(item.path);
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              title={future ? `${item.description} (coming in phase ${item.phase})` : digit ? `${item.description} (press ${digit})` : item.description}
              aria-keyshortcuts={digit ?? undefined}
              className={({ isActive }) =>
                [
                  "relative flex h-[47px] min-h-[39px] shrink flex-col items-center justify-center gap-1 rounded-l-lg transition-colors focus-visible:-outline-offset-2",
                  isActive ? "bg-bg text-accent" : dim ? "text-lamp-ink/70 hover:bg-lamp" : "text-lamp-ink hover:bg-lamp hover:text-fg",
                ].join(" ")
              }
            >
              <Icon className="h-[19px] w-[19px]" strokeWidth={1.8} aria-hidden />
              <span className="text-[11.5px] leading-none font-medium">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
      {current && <Quick casePath={current.path} />}
    </aside>
  );
}

/** What you keep at hand, with how much is in it. */
function Quick({ casePath }: { casePath: string }) {
  const navigate = useNavigate();
  const open = useUi((s) => s.pinned);
  const { data: pins } = usePins();
  const { data: times } = useQuery({ queryKey: ["timeline", "count", casePath], queryFn: () => get<{ count: number }>("/api/timeline/count") });
  const cls = "flex h-11 flex-col items-center justify-center gap-0.5 rounded-l-lg transition-colors hover:bg-lamp hover:text-fg focus-visible:-outline-offset-2";
  return (
    <div className="shrink-0 border-t border-lamp-line/60 py-1 pl-1.5">
      <button className={`${cls} w-full ${open ? "bg-lamp text-fg" : "text-lamp-ink"}`} aria-pressed={open} title="What you pinned: open, sort, send on, make a report" onClick={() => useUi.getState().setPinned(!open)} onKeyDown={(e) => e.key === "Escape" && useUi.getState().setPinned(false)} data-testid="rail-pinned">
        <span className="flex items-center gap-1.5 text-[15px] leading-none font-semibold tabular-nums"><Pin className="h-3.5 w-3.5" aria-hidden /> {pins?.pins.length ?? 0}</span>
        <span className="text-[11.5px] leading-none font-medium">Pinned</span>
      </button>
      <button className={`${cls} w-full text-lamp-ink`} title="Photos, posts and events that have a time" onClick={() => navigate("/timeline")} data-testid="rail-timeline">
        <span className="flex items-center gap-1.5 text-[15px] leading-none font-semibold tabular-nums"><Clock className="h-3.5 w-3.5" aria-hidden /> {times?.count ?? 0}</span>
        <span className="text-[11.5px] leading-none font-medium">In time</span>
      </button>
    </div>
  );
}
