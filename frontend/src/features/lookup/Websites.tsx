import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { toast } from "@/lib/stores";
import { fillIn, GROUPS, sitesFor } from "./sites";

/** Opens a page in the browser of Trace, where it can be saved as it is now. */
function useOpenHere() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return async (url: string) => {
    try {
      qc.setQueryData(["browser"], await post("/api/browser/open", { urls: [url], tab: null }));
      navigate("/browser");
    } catch (e) {
      toast.error(tr("The page could not be opened"), errorMessage(e));
    }
  };
}

function Here({ url, name }: { url: string; name: string }) {
  const open = useOpenHere();
  const say = tr("Open {0} in the browser of Trace, where you can save the page", name);
  return <button className="btn btn-ghost btn-sm" title={say} aria-label={say} onClick={() => void open(url)}><Globe className="h-3.5 w-3.5" /></button>;
}

/** The websites that take this kind of thing, with it already filled in. */
export function SiteLinks({ kind, target }: { kind: string; target: string }) {
  return (
    <ul data-testid="site-links">
      {sitesFor(kind).map((x) => {
        const url = fillIn(x.for![kind], target);
        return (
          <li key={x.name} className="flex items-center gap-3 border-t border-line py-1.5">
            <a className="group min-w-0 flex-1" href={url} target="_blank" rel="noreferrer">
              <bdi className="font-medium group-hover:text-accent">{x.name}</bdi>
              <span className="block text-[13px] text-muted">{x.about}</span>
            </a>
            <Here url={url} name={x.name} />
          </li>
        );
      })}
    </ul>
  );
}

const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function Websites() {
  const [q, setQ] = useState("");
  const words = plain(q).split(/\s+/).filter(Boolean);
  const shown = GROUPS.map((g) => ({ ...g, sites: g.sites.filter((x) => words.every((w) => plain(`${x.name} ${x.about} ${g.title} ${x.url}`).includes(w))) })).filter((g) => g.sites.length);
  const total = GROUPS.reduce((n, g) => n + g.sites.length, 0);
  return (
    <div className="px-8 pt-9 pb-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="title text-[clamp(44px,5vw,72px)] !leading-[0.9]">{tr("Websites")}</h1>
          <p className="mt-3 max-w-2xl text-[14px] text-muted">{tr("{0} free websites for research. Look something up in Trace first, and they open with it already filled in.", total)}</p>
        </div>
        <input className="input !h-10 !w-80 !text-[15px]" type="search" dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search: ships, leaks, maps…")} aria-label={tr("Search the websites")} />
      </div>
      {!shown.length && <p className="mt-10 text-[15px] text-muted">{tr("No website in the list fits these words.")}</p>}
      {shown.map((g) => (
        <section key={g.id} className="mt-9" aria-labelledby={`g-${g.id}`}>
          <h2 id={`g-${g.id}`} className="title mb-2 text-[28px]">{g.title}</h2>
          <ul className="grid gap-x-12 md:grid-cols-2 2xl:grid-cols-3">
            {g.sites.map((x) => (
              <li key={x.name} className="flex items-start gap-3 border-t border-line py-2.5" data-testid="site">
                <a className="group min-w-0 flex-1" href={x.url} target="_blank" rel="noreferrer">
                  <bdi className="text-[15px] font-medium group-hover:text-accent">{x.name}</bdi>
                  <span className="block text-[13px] text-muted">{x.about}{x.account && ` ${tr("(free account needed)")}`}</span>
                </a>
                <Here url={x.url} name={x.name} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
