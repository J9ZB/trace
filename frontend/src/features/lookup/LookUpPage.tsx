import { useSearchParams } from "react-router-dom";
import { tr } from "@/lib/i18n";
import { History } from "./History";
import { Result } from "./Result";
import { SearchTab } from "./SearchTab";
import { Tools } from "./Tools";
import { Websites } from "./Websites";

const TABS = [
  ["search", tr("Search")],
  ["tools", tr("Tools")],
  ["websites", tr("Websites")],
  ["history", tr("History")],
] as const;

export function LookUpPage() {
  const [params, setParams] = useSearchParams();
  const id = Number(params.get("id"));
  const tab = id ? "search" : (params.get("tab") ?? "search");
  return (
    <div className="flex h-full flex-col" data-testid="lookup">
      <nav className="flex shrink-0 items-center gap-1 border-b border-line px-8 pt-3" aria-label={tr("Look up")}>
        {TABS.map(([t, name]) => (
          <button key={t} className={`-mb-px border-b-2 px-3 py-2.5 text-[14px] font-medium ${tab === t ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"}`} aria-current={tab === t ? "page" : undefined} onClick={() => setParams(t === "search" ? {} : { tab: t })}>{name}</button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {id ? <Result key={id} id={id} /> : tab === "tools" ? <Tools /> : tab === "websites" ? <Websites /> : tab === "history" ? <History /> : <SearchTab key={`${params.get("kind")}|${params.get("q")}`} />}
      </div>
    </div>
  );
}
