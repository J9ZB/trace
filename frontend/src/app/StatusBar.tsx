import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CircleHelp, House, Keyboard, Search, UserRound, WifiOff } from "lucide-react";
import { AnalysisStatus } from "@/components/AnalysisStatus";
import { JobTray } from "@/components/JobTray";
import { pageFor } from "@/features/help/pages";
import { TzToggle } from "@/components/TzToggle";
import { platformLabel, useExamSession } from "@/lib/accounts";
import { plural } from "@/lib/format";
import { useCurrentCase } from "@/lib/queries";
import { useJobs, useUi } from "@/lib/stores";
import { tr } from "@/lib/i18n";

const item = "flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-start text-xs text-lamp-ink transition-colors hover:bg-lamp hover:text-fg";

/** One bar for everything that is true on every screen: which project, whose account, what is running, which clock. */
/** A short break is normal. After a few seconds without the server, Trace itself is not running. */
function useClosed(connected: boolean): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (connected) return setClosed(false);
    const t = setTimeout(() => setClosed(true), 6000);
    return () => clearTimeout(t);
  }, [connected]);
  return closed;
}

export function StatusBar() {
  const { data: current } = useCurrentCase();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const help = useUi((s) => s.help);
  const setHelp = useUi((s) => s.setHelp);
  const connected = useJobs((s) => s.connected);
  const closed = useClosed(connected);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);

  return (
    <footer className="relative z-30 flex h-11 shrink-0 items-center gap-1 bg-lamp-deep px-2">
      <button onClick={() => navigate("/cases")} className={`${item} max-w-64 shrink`} data-testid="current-case-button" title={current ? `${current.name}, ${plural(current.evidence_count, "item")}` : tr("Home")}>
        <House className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="truncate font-semibold text-fg">{current ? current.name : tr("Home")}</span>
        {current && <span className="hidden shrink-0 xl:inline">{plural(current.evidence_count, "item")}</span>}
      </button>
      {current && <Subject />}
      {current && <AnalysisStatus />}
      <div className="flex-1" />
      <JobTray />
      {!connected && (
        <span className="flex h-8 items-center gap-1.5 px-2 text-xs text-warn" role="status">
          <WifiOff className="h-3.5 w-3.5" aria-hidden />{closed ? tr("Trace is closed. Start it again and this page goes on.") : tr(" Reconnecting")}
        </span>
      )}
      <TzToggle />
      <button className={item} onClick={() => setPaletteOpen(true)} title={tr("Search (Ctrl+K)")} aria-label={tr("Search")}>
        <Search className="h-4 w-4" aria-hidden />
      </button>
      <button className={item} onClick={() => setHelp(help ? null : pageFor(pathname))} aria-pressed={!!help} title={tr("Help for this screen")} aria-label={tr("Help for this screen")} data-testid="help-button">
        <CircleHelp className="h-4 w-4" aria-hidden /> <span className="hidden lg:inline">{tr("Help")}</span>
      </button>
      <button className={item} onClick={() => setShortcutsOpen(true)} title={tr("Keyboard shortcuts (?)")} aria-label={tr("Keyboard shortcuts")}>
        <Keyboard className="h-4 w-4" aria-hidden />
      </button>
    </footer>
  );
}

/** The account you look at, and whether a work session is running. Not shown when there is neither. */
function Subject() {
  const { data: c } = useCurrentCase();
  const { data: sess } = useExamSession();
  const navigate = useNavigate();
  const a = c?.current_account;
  if (!a && !sess?.active) return null;
  return (
    <button onClick={() => navigate("/session")} className={`${item} max-w-56 shrink`} data-testid="subject-card" title={a ? tr("Account on {0}", platformLabel(a.platform)) : tr("Work session")}>
      <UserRound className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
      <span className="truncate">{a ? `@${a.handle}` : tr("Work session")}</span>
      {sess?.active && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-ok" role="img" aria-label={tr("Work session running")} title={tr("Work session running")} />}
    </button>
  );
}
