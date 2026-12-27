import { useState } from "react";
import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PanelLeftClose, PanelLeftOpen, Pin } from "lucide-react";
import { digitFor, NAV_GROUPS, type NavItem } from "./nav";
import { usePins } from "@/features/pinned/pins";
import { get } from "@/lib/api";
import { useCurrentCase } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { tr } from "@/lib/i18n";

const KEY = "trace.menu";

/** Wide with names, or small with icons only. Starts small on a narrow window until you choose. */
function startsSmall(): boolean {
  const saved = localStorage.getItem(KEY);
  return saved ? saved === "small" : window.innerWidth < 1180;
}

const row = "relative flex h-8 min-h-[25px] shrink items-center gap-3 rounded-s-lg text-[13.5px] font-medium transition-colors focus-visible:-outline-offset-2";

export function Rail() {
  const { data: current } = useCurrentCase();
  const [small, setSmall] = useState(startsSmall);
  const toggle = () => {
    localStorage.setItem(KEY, small ? "wide" : "small");
    setSmall(!small);
  };
  const Toggle = small ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside className={`flex shrink-0 flex-col bg-lamp-deep ${small ? "w-14" : "w-[190px]"}`}>
      <div className={`flex h-14 shrink-0 items-center ${small ? "justify-center" : "justify-between pe-2 ps-4"}`}>
        {!small && <span className="font-display text-[30px] leading-none font-black text-fg">{tr("Trace")}</span>}
        <button className="rounded-md p-2 text-lamp-ink hover:bg-lamp hover:text-fg" onClick={toggle} aria-label={small ? tr("Show menu names") : tr("Make menu smaller")} title={small ? tr("Show menu names") : tr("Make menu smaller")}>
          <Toggle className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden />
        </button>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 ps-1.5 [scrollbar-width:none]!" aria-label={tr("Main")}>
        {NAV_GROUPS.map((g) => (
          <div key={g.title} className="contents" role="group" aria-label={g.title || undefined}>
            {g.title && (small ? <div className="mx-2 my-1.5 h-px shrink-0 bg-lamp-line/70" aria-hidden /> : <div className="shrink-0 px-2.5 pt-2 pb-0.5 text-[11.5px] text-lamp-ink/75" aria-hidden>{g.title}</div>)}
            {g.items.map((item) => <Item key={item.path} item={item} small={small} casePath={current?.path} />)}
            {g.items.some((i) => i.path === "/board") && current && <Pinned small={small} />}
          </div>
        ))}
      </nav>
    </aside>
  );
}

function Item({ item, small, casePath }: { item: NavItem; small: boolean; casePath?: string }) {
  const digit = digitFor(item.path);
  const Icon = item.icon;
  return (
    <NavLink
      to={item.path}
      title={`${small ? `${item.label}: ` : ""}${item.description}${digit ? tr(" (press {0})", digit) : ""}`}
      aria-label={item.label}
      aria-keyshortcuts={digit ?? undefined}
      className={({ isActive }) => `${row} ${small ? "justify-center" : "px-2.5"} ${isActive ? "bg-bg text-accent" : "text-lamp-ink hover:bg-lamp hover:text-fg"}`}
    >
      <Icon className="h-[17px] w-[17px] shrink-0" strokeWidth={1.8} aria-hidden />
      {!small && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
      {!small && item.path === "/timeline" && casePath && <Timed casePath={casePath} />}
    </NavLink>
  );
}

const count = "text-xs font-semibold tabular-nums text-lamp-ink";

function Timed({ casePath }: { casePath: string }) {
  const { data } = useQuery({ queryKey: ["timeline", "count", casePath], queryFn: () => get<{ count: number }>("/api/timeline/count") });
  return data?.count ? <span className={count} data-testid="rail-timeline">{data.count}</span> : null;
}

function Pinned({ small }: { small: boolean }) {
  const open = useUi((s) => s.pinned);
  const n = usePins().data?.pins.length ?? 0;
  return (
    <button className={`${row} ${small ? "justify-center" : "px-2.5"} ${open ? "bg-lamp text-fg" : "text-lamp-ink hover:bg-lamp hover:text-fg"}`} aria-pressed={open} aria-label={tr("Pinned, {0}", n)} title={tr("{0}What you pinned, and the report", small ? tr("Pinned: ") : "")} onClick={() => useUi.getState().setPinned(!open)} onKeyDown={(e) => e.key === "Escape" && useUi.getState().setPinned(false)} data-testid="rail-pinned">
      <Pin className="h-[17px] w-[17px] shrink-0" strokeWidth={1.8} aria-hidden />
      {!small && <span className="min-w-0 flex-1 truncate text-start">{tr("Pinned")}</span>}
      {n > 0 && <span className={small ? "absolute top-0.5 end-1.5 text-[10px] font-bold text-fg" : count}>{n}</span>}
    </button>
  );
}
