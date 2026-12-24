import { useNavigate } from "react-router-dom";
import { Briefcase, Keyboard, Search, UserRound, WifiOff } from "lucide-react";
import { AnalysisStatus } from "@/components/AnalysisStatus";
import { JobTray } from "@/components/JobTray";
import { TzToggle } from "@/components/TzToggle";
import { platformLabel, useExamSession } from "@/lib/accounts";
import { plural } from "@/lib/format";
import { useCurrentCase } from "@/lib/queries";
import { useJobs, useUi } from "@/lib/stores";

const item = "flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs text-lamp-ink transition-colors hover:bg-lamp hover:text-fg";

/** One bar for everything that is true on every screen: which case, whose account, what is running, which clock. */
export function StatusBar() {
  const { data: current } = useCurrentCase();
  const navigate = useNavigate();
  const connected = useJobs((s) => s.connected);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);

  return (
    <footer className="relative z-30 flex h-11 shrink-0 items-center gap-1 bg-lamp-deep px-2">
      <button onClick={() => navigate("/cases")} className={`${item} max-w-64 shrink`} data-testid="current-case-button" title={current ? `${current.name}, ${plural(current.evidence_count, "evidence item")}` : "Open or create a case"}>
        <Briefcase className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="truncate font-semibold text-fg">{current ? current.name : "No case open"}</span>
        {current && <span className="hidden shrink-0 xl:inline">{plural(current.evidence_count, "evidence item")}</span>}
      </button>
      {current && <Subject />}
      {current && <AnalysisStatus />}
      <div className="flex-1" />
      <JobTray />
      {!connected && (
        <span className="flex h-8 items-center gap-1.5 px-2 text-xs text-warn" role="status">
          <WifiOff className="h-3.5 w-3.5" aria-hidden /> Reconnecting
        </span>
      )}
      <TzToggle />
      <button className={item} onClick={() => setPaletteOpen(true)} title="Commands (Ctrl+K)" aria-label="Commands">
        <Search className="h-4 w-4" aria-hidden />
      </button>
      <button className={item} onClick={() => setShortcutsOpen(true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
        <Keyboard className="h-4 w-4" aria-hidden />
      </button>
    </footer>
  );
}

/** The subject account under examination and whether an examination session is running. */
function Subject() {
  const { data: c } = useCurrentCase();
  const { data: sess } = useExamSession();
  const navigate = useNavigate();
  const a = c?.current_account;
  return (
    <button onClick={() => navigate("/session")} className={`${item} max-w-56 shrink`} data-testid="subject-card" title={a ? `Subject account on ${platformLabel(a.platform)}` : "Choose the subject account on Session"}>
      <UserRound className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
      <span className="truncate">{a ? `@${a.handle}` : "No subject account"}</span>
      {sess?.active && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-ok" role="img" aria-label="Examination session running" title="Examination session running" />}
    </button>
  );
}
