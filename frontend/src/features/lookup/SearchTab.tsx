import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Search } from "lucide-react";
import { get, post, project } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { keptStore } from "@/lib/kept";
import { tr, tx } from "@/lib/i18n";
import { thingName } from "@/lib/serverText";
import { toast } from "@/lib/stores";
import { Facts } from "./Facts";
import { sitesFor } from "./sites";
import { SiteLinks } from "./Websites";
import { KIND_HINT, KIND_NAME, type Guess, type LookUpRow } from "./types";

/** Sources switched on or off by hand stay that way. */
const useChoice = keptStore<{ sources: Record<string, boolean> }>("lookup", () => ({ sources: {} }));

function useLater(text: string, ms: number): string {
  const [v, setV] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setV(text), ms);
    return () => clearTimeout(t);
  }, [text, ms]);
  return v;
}

export function SearchTab() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState(params.get("q") ?? "");
  const [kind, setKind] = useState(params.get("kind") ?? "");
  const [dating, setDating] = useState(false);
  const [busy, setBusy] = useState(false);
  const wanted = useLater(text.trim(), 200);
  useState(() => useChoice.getState().tag !== project.tag && useChoice.getState().set({})); // what was kept for this project
  const choice = useChoice((s) => s.v.sources);
  const keep = useChoice((s) => s.set);

  const { data, error, isPlaceholderData: old } = useQuery({
    queryKey: ["lookup-detect", wanted, kind],
    enabled: !!wanted,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async () => (kind ? [await post<Guess>("/api/lookup/options", { kind, text: wanted })] : post<Guess[]>("/api/lookup/detect", { text: wanted })),
  });
  const guesses = text.trim() ? data ?? [] : [];
  const g = guesses[0];
  const on = (id: string, usual: boolean) => choice[id] ?? usual;
  const chosen = g?.sources.filter((s) => on(s.id, s.on)) ?? [];
  const ready = !!g && !old && !error && wanted === text.trim(); // never start with the answer to what stood here before

  const start = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const r = await post<{ id: number }>("/api/lookup", { kind: g.kind, text: g.target, sources: chosen.map((s) => s.id), extra: dating ? ["dating"] : [] });
      void qc.invalidateQueries({ queryKey: ["lookups"] });
      navigate(`/lookup?id=${r.id}`);
    } catch (e) {
      toast.error(tr("Could not start"), errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="px-8 pt-9 pb-12">
      <h1 className="title text-[clamp(56px,7vw,104px)] !leading-[0.86]">{tr("Look up")}</h1>
      <form className="mt-7 flex max-w-4xl gap-2" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <input dir="auto" autoFocus className="input min-w-0 flex-1 !h-13 !px-4 !text-[17px]" maxLength={2000} value={text} spellCheck={false} autoComplete="off" onChange={(e) => { setText(e.target.value); setKind(""); }} placeholder={tr("Email, username, website, phone number, plane, ship, wallet…")} aria-label={tr("What to look up")} />
        <button className="btn btn-primary btn-lg !h-13 !px-6" disabled={!ready || busy || (!chosen.length && g.kind !== "username" && !g.facts.length)}>{busy ? <Loader2 className="h-4.5 w-4.5 animate-spin" /> : <Search className="h-4.5 w-4.5" />}{tr("Look up")}</button>
      </form>
      {!text.trim() ? <Start onPick={(t, k) => { setText(t); setKind(k); }} /> : error ? (
        <div className="mt-5 max-w-4xl text-[14px]" role="alert"><p className="text-danger">{errorMessage(error)}</p><Kinds kind={kind} guesses={[]} onKind={setKind} /></div>
      ) : !g ? data && !old && wanted === text.trim() && (
        <div className="mt-5 max-w-4xl text-[14px]"><p className="text-muted">{tr("Trace does not know what this is. Choose it yourself:")}</p><Kinds kind={kind} guesses={[]} onKind={setKind} /></div>
      ) : (
        <div className="mt-5">
          <Kinds kind={g.kind} guesses={guesses.map((x) => x.kind)} onKind={setKind} />
          {g.problem && <p className="mt-3 flex max-w-4xl items-start gap-2 text-[14px] text-warn" role="alert"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{thingName(g.problem)}</p>}
          <div className="mt-7 grid items-start gap-x-12 gap-y-9 xl:grid-cols-2">
            <section aria-labelledby="who">
              <h2 id="who" className="title text-[28px]">{tr("Who is asked")}</h2>
              <p className="mt-1.5 mb-3 text-[13px] text-muted">{tr("Nothing is sent before you start. Each service sees what you look up and your internet address.")}</p>
              {g.kind === "username" && <UsernameRow dating={dating} onDating={setDating} />}
              {g.sources.map((s) => (
                <label key={s.id} className="flex cursor-pointer items-start gap-3 border-t border-line py-2.5" data-testid="source">
                  <input type="checkbox" className="mt-1 h-4 w-4" checked={on(s.id, s.on)} onChange={(e) => keep({ sources: { ...choice, [s.id]: e.target.checked } })} />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{thingName(s.about)}</span>
                    <span className="block text-[13px] text-muted">{tx("{0} gets: {1}", <bdi>{s.service}</bdi>, thingName(s.sends))}{s.touches && <span className="text-warn"> {tr("The owner of the website can see your visit.")}</span>}</span>
                  </span>
                </label>
              ))}
              {!g.sources.length && g.kind !== "username" && <p className="border-t border-line py-3 text-[14px] text-muted">{tr("Nobody has to be asked for this. Everything is worked out on this PC.")}</p>}
            </section>
            <div className="space-y-9">
              {g.facts.length > 0 && <section aria-labelledby="known"><h2 id="known" className="title mb-3 text-[28px]">{tr("Known without asking")}</h2><Facts facts={g.facts} from={tr("Look up")} /></section>}
              {g.variants.length > 0 && (
                <section aria-labelledby="variants">
                  <h2 id="variants" className="title mb-3 text-[28px]">{tr("Similar names")}</h2>
                  <div className="flex flex-wrap gap-1.5">{g.variants.map((v) => <button key={v} className="btn btn-sm mono" onClick={() => { setText(v); setKind("username"); }}><bdi>{v}</bdi></button>)}</div>
                </section>
              )}
              {sitesFor(g.kind).length > 0 && <section aria-labelledby="sites"><h2 id="sites" className="title mb-1.5 text-[28px]">{tr("Open it on other websites")}</h2><SiteLinks kind={g.kind} target={g.target} /></section>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function UsernameRow({ dating, onDating }: { dating: boolean; onDating: (v: boolean) => void }) {
  return (
    <div className="border-t border-line py-2.5">
      <div className="font-medium">{tr("Which websites have a page with this name")}</div>
      <p className="text-[13px] text-muted">{tr("About 550 websites each get the username once. Trace only notes whether the page exists and keeps nothing from it. Websites that ask not to be checked by programs are left out.")}</p>
      <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" checked={dating} onChange={(e) => onDating(e.target.checked)} />{tr("Also dating websites")}</label>
    </div>
  );
}

/** What it is, with the other things it could be. Everything else is in the list. */
function Kinds({ kind, guesses, onKind }: { kind: string; guesses: string[]; onKind: (k: string) => void }) {
  return (
    <label className="mt-3 flex flex-wrap items-center gap-2 text-[14px]">
      <span className="text-muted">{tr("This is:")}</span>
      <select className="input !h-9 !w-auto !text-[14px] font-medium" value={kind} onChange={(e) => onKind(e.target.value)} data-testid="kind">
        {!kind && <option value="">{tr("Choose")}</option>}
        {guesses.length > 1 && <optgroup label={tr("Likely")}>{guesses.map((k) => <option key={k} value={k}>{KIND_NAME[k]}</option>)}</optgroup>}
        {guesses.length > 1 ? <optgroup label={tr("Everything")}>{Object.entries(KIND_NAME).filter(([k]) => !guesses.includes(k)).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</optgroup> : Object.entries(KIND_NAME).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
      </select>
    </label>
  );
}

function Start({ onPick }: { onPick: (text: string, kind: string) => void }) {
  const { data } = useQuery({ queryKey: ["lookups"], queryFn: () => get<LookUpRow[]>("/api/lookup") });
  return (
    <>
      {!!data?.length && (
        <p className="mt-4 flex flex-wrap items-center gap-1.5 text-[13px] text-muted">{tr("Last:")}{data.slice(0, 6).map((r) => <Link key={r.id} to={`/lookup?id=${r.id}`} className="btn btn-sm max-w-64"><bdi className="truncate">{r.target}</bdi></Link>)}</p>
      )}
      <h2 className="title mt-10 mb-3 text-[28px]">{tr("What you can look up")}</h2>
      <ul className="grid gap-x-12 md:grid-cols-2 2xl:grid-cols-3">
        {KIND_HINT.map(([kind, says, example]) => (
          <li key={kind} className="border-t border-line">
            <button className="group block w-full py-2.5 text-start" title={tr("Try it with {0}", example)} onClick={() => onPick(example, kind === "link" ? "" : kind)}>
              <span className="text-[16px] font-medium group-hover:text-accent">{KIND_NAME[kind]}</span>
              <span className="block text-[13px] text-muted">{says}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
