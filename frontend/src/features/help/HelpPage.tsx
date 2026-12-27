import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Keyboard, Route } from "lucide-react";
import { useUi } from "@/lib/stores";
import { HelpText } from "./HelpText";
import { ALL_PAGES, HELP, searchHelp, type HelpEntry } from "./pages";
import { tr } from "@/lib/i18n";

export function HelpPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const page = ALL_PAGES.find((p) => p.id === params.get("page")) ?? ALL_PAGES[0];
  const found = q.trim() ? searchHelp(q) : null;
  const go = (id: string) => setParams({ page: id });
  const link = (p: HelpEntry) => (
    <li key={p.id}>
      <button className={`w-full rounded-md px-2.5 py-1.5 text-start text-[13.5px] ${p.id === page.id ? "bg-raised font-semibold text-accent" : "text-muted hover:bg-panel-2 hover:text-fg"}`} aria-current={p.id === page.id ? "page" : undefined} onClick={() => go(p.id)}>{p.title}</button>
    </li>
  );
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(210px,270px)_minmax(0,1fr)]">
      <nav className="flex min-h-0 flex-col border-e border-line bg-panel" aria-label={tr("Help pages")}>
        <div className="shrink-0 px-4 pt-5 pb-3">
          <h1 className="title mb-3 text-[34px]">{tr("Help")}</h1>
          <input className="input" type="search" placeholder={tr("Search the help")} aria-label={tr("Search the help")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {found ? (found.length ? <ul>{found.map(link)}</ul> : <p className="px-2.5 text-[13px] text-muted">{tr("Nothing about this. Try one shorter word.")}</p>) : HELP.map((g) => (
            <section key={g.title} className="mb-4">
              <h2 className="px-2.5 pb-1 text-xs text-faint">{g.title}</h2>
              <ul>{g.pages.map(link)}</ul>
            </section>
          ))}
          {!found && <button className="btn btn-sm mx-2.5 mb-2" onClick={() => useUi.getState().setTour(true)}><Route className="h-3.5 w-3.5" /> {tr("Start the tour")}</button>}
          {!found && <button className="btn btn-sm mx-2.5" onClick={() => useUi.getState().setShortcutsOpen(true)}><Keyboard className="h-3.5 w-3.5" />{tr(" Keyboard shortcuts")}</button>}
        </div>
      </nav>
      <div key={page.id} className="min-h-0 overflow-y-auto px-8 pt-9 pb-20 lg:px-14">
        <div className="max-w-[68ch] [&_h1]:text-[52px] [&_h1]:mb-5 [&_.markdown]:text-[15px]"><HelpText page={page} onPage={go} /></div>
      </div>
    </div>
  );
}
