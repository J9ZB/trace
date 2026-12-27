import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { BookOpen, X } from "lucide-react";
import { useUi } from "@/lib/stores";
import { HelpText } from "./HelpText";
import { ALL_PAGES, pageFor } from "./pages";
import { tr } from "@/lib/i18n";

/** Help next to the screen it is about. It follows when you go to another screen. */
export function HelpPanel() {
  const id = useUi((s) => s.help);
  const setHelp = useUi((s) => s.setHelp);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const last = useRef(pathname);
  useEffect(() => {
    if (last.current === pathname) return;
    last.current = pathname;
    if (useUi.getState().help) setHelp(pathname === "/help" ? null : pageFor(pathname));
  }, [pathname, setHelp]);
  const page = ALL_PAGES.find((p) => p.id === id);
  if (!page) return null;
  return (
    <aside className="absolute inset-y-0 end-0 z-[36] flex w-[400px] max-w-full flex-col border-s border-line-strong bg-panel shadow-[-18px_0_40px_rgb(0_0_0/0.45)]" aria-label={tr("Help")} data-testid="help-panel" onKeyDown={(e) => e.key === "Escape" && setHelp(null)}>
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2.5">
        <button className="btn btn-sm" onClick={() => navigate(`/help?page=${page.id}`)}><BookOpen className="h-3.5 w-3.5" />{tr(" All help")}</button>
        <span className="flex-1" />
        <button className="btn btn-ghost btn-sm" onClick={() => setHelp(null)} aria-label={tr("Close help")} autoFocus><X className="h-4 w-4" /></button>
      </div>
      <div key={page.id} className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-10"><HelpText page={page} onPage={setHelp} /></div>
    </aside>
  );
}
