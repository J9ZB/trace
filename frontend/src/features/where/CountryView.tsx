import { useEffect, useMemo, useState } from "react";
import { Check, CircleHelp, Copy, X } from "lucide-react";
import { WorldMap, loadWorld, type Shape } from "@/components/WorldMap";
import { ErrorState, Loading } from "@/components/ui";
import { copyText } from "@/lib/copy";
import { plural } from "@/lib/format";
import { KIND, facts, halvesOf, valueName, verdict, type Clue, type Country, type Halves, type Kind } from "./clues";
import { HARD, next, odds, percent, type Ask, type Odds } from "./odds";
import { Socket } from "./Socket";
import { addClue, useWhere, useWhereState } from "./store";
import { tr } from "@/lib/i18n";

const OUT = "#1d1516";
const NONE = "#6d5553";
const LOW = [61, 36, 39];
const HIGH = [255, 66, 74];
/** One colour from dark to bright: the root keeps countries with a few percent visible. */
const shade = (part: number) => `rgb(${LOW.map((v, i) => Math.round(v + (HIGH[i] - v) * Math.sqrt(part))).join(",")})`;
const SHOWN = 10;

export function CountryView() {
  const { clues, start } = useWhereState();
  const set = useWhere((s) => s.set);
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [over, setOver] = useState<Shape | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [goTo, setGoTo] = useState<Shape | null>(null);
  const [all, setAll] = useState(false);
  const [side, setSide] = useState<"next" | "compare">("next");
  const load = () => {
    setError(null);
    loadWorld().then(setShapes, setError);
  };
  useEffect(load, []);
  const halves = useMemo(() => halvesOf(shapes ?? []), [shapes]);
  const rows = useMemo(() => odds(clues, halves, start), [clues, halves, start]);
  const asks = useMemo(() => next(rows, new Set(clues.map((c) => c.kind))).slice(0, 3), [rows, clues]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.country.id, r])), [rows]);
  const left = rows.filter((r) => r.p > 0);
  const top = left[0]?.p ?? 1;
  const only = left.length === 1;
  const chosen = rows.find((r) => r.country.code === picked) ?? null;
  const shapeOf = (r: Odds | null) => (r && shapes?.find((s) => s.id === r.country.id)) || null;
  const pick = (r: Odds) => {
    setPicked(r.country.code);
    setGoTo(shapeOf(r));
  };
  const pointed = over ? byId.get(over.id ?? "") : undefined;
  const any = clues.length > 0;
  const copy = () => void copyText([...left.slice(0, 5).map((r) => `${r.country.name}: ${percent(r.p, only)}`), "", ...clues.map((c) => `${KIND[c.kind]}: ${c.label}${c.sure ? "" : tr(" (maybe)")}`), tr("An estimate from Trace, not proof.")].join("\n"));

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden bg-well">
        {error ? <ErrorState error={error} onRetry={load} /> : !shapes ? <Loading label={tr("Drawing the map")} /> : (
          <WorldMap fill shapes={shapes} marked={(over ?? shapeOf(chosen))?.key ?? null} goTo={goTo} onOver={setOver} label={tr("World map, the likely countries are brighter")} testid="where-world"
            ring={any ? (s) => (byId.get(s.id ?? "")?.p ?? 0) > top * 0.25 : undefined}
            onPick={(s) => { const r = s && byId.get(s.id ?? ""); setPicked(r ? r.country.code : null); }}
            look={(s) => { const p = byId.get(s.id ?? "")?.p ?? 0; return { fill: !any ? NONE : p ? shade(p / top) : OUT }; }} />
        )}
        <p className="pointer-events-none absolute start-4 top-4 max-w-[60%] rounded-md bg-bg/90 px-3 py-2 text-[13px]" aria-live="polite" data-testid="where-point">
          {over ? <><b>{pointed?.country.name ?? over.name}</b>{any && pointed ? ` ${percent(pointed.p, only)}${pointed.against.length ? `. ${tr("Against it: {0}", pointed.against.map((c) => c.label).join(", "))}` : ""}` : ""}</> : <span className="text-muted">{any ? tr("Brighter means more likely. Click a country for its facts.") : tr("Point at a country, or click it for its facts")}</span>}
        </p>
      </div>
      <div className="flex h-[44%] min-h-[300px] shrink-0 border-t border-line">
        <section className="min-w-0 flex-1 overflow-y-auto p-5" aria-label={tr("Countries")}>
          <div className="flex items-start gap-3">
            <h2 className="title flex-1 text-[30px] !leading-none" data-testid="where-count">{!any ? tr("{0} countries and territories", rows.length) : left.length ? <>{left[0].country.name} <span className="text-accent">{percent(left[0].p, only)}</span></> : tr("No country fits every sure clue")}</h2>
            {any && left.length > 0 && <button className="btn btn-ghost btn-sm" onClick={copy}><Copy className="h-3.5 w-3.5" />{tr(" Copy")}</button>}
          </div>
          <p className="mt-2 mb-3 max-w-[70ch] text-[13px] text-muted">{!any ? tr("Add a clue on the left to see which country is likely.") : left.length ? tr("An estimate, not proof. Signs, imported cars and roaming phones can mislead.") : tr("Set the clue you trust least to Maybe, or remove it.")}</p>
          {any && !left.length && <Mend clues={clues} halves={halves} how={start} onMaybe={(id) => set({ clues: clues.map((c) => (c.id === id ? { ...c, sure: false } : c)) })} />}
          {any && left.length > 0 && (
            <>
              <ol data-testid="where-rank">
                {(all ? left : left.slice(0, SHOWN)).map((r) => <Bar key={r.country.code} r={r} part={r.p / top} only={only} on={picked === r.country.code} onPick={() => pick(r)} />)}
              </ol>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
                {left.length > SHOWN && <button className="btn btn-sm" onClick={() => setAll(!all)}>{all ? tr("Show fewer") : tr("Show all {0}", left.length)}</button>}
                {rows.length > left.length && <span>{tr("{0} ruled out", plural(rows.length - left.length, "country", "countries"))}</span>}
                <label className="ms-auto flex items-center gap-2" title={tr("More pictures come from countries with many people. Without this, every country starts the same.")}><input type="checkbox" checked={start === "people"} onChange={(e) => set({ start: e.target.checked ? "people" : "same" })} />{tr("Countries with more people are more likely")}</label>
              </div>
            </>
          )}
        </section>
        {chosen ? <Card row={chosen} clues={clues} halves={halves} only={only} onClose={() => setPicked(null)} /> : any && left.length > 1 && (
          <aside className="flex w-[min(400px,46%)] shrink-0 flex-col border-s border-line bg-panel" aria-label={tr("What to do next")}>
            <div className="flex gap-1 border-b border-line px-4 py-2" role="radiogroup" aria-label={tr("What to show")}>
              {([["next", tr("What to look for next")], ["compare", tr("Compare the top 3")]] as const).map(([k, l]) => <button key={k} role="radio" aria-checked={side === k} className={`rounded px-2.5 py-1.5 text-[13px] font-medium ${side === k ? "bg-raised text-fg" : "text-muted hover:text-fg"}`} onClick={() => setSide(k)}>{l}</button>)}
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-4">{side === "next" ? <Next asks={asks} /> : <Compare countries={left.slice(0, 3).map((r) => r.country)} />}</div>
          </aside>
        )}
      </div>
    </div>
  );
}

function Bar({ r, part, only, on, onPick }: { r: Odds; part: number; only: boolean; on: boolean; onPick: () => void }) {
  const note = r.against.length ? tr("Against it: {0}", r.against.map((c) => c.label).join(", ")) : r.unknown.length ? tr("Not known here: {0}", r.unknown.map((c) => c.label).join(", ")) : "";
  return (
    <li>
      <button className={`grid w-full grid-cols-[minmax(90px,190px)_1fr_48px] items-center gap-3 rounded-md px-2 py-1.5 text-start text-[14px] hover:bg-raised ${on ? "bg-raised" : ""}`} aria-pressed={on} title={note || undefined} onClick={onPick}>
        <span className="min-w-0"><span className="block truncate">{r.country.name}</span>{note && <span className="block truncate text-xs text-muted">{note}</span>}</span>
        <span className="h-2 overflow-hidden rounded-sm bg-raised" aria-hidden><span className="block h-full rounded-e-sm" style={{ width: `${Math.max(1, part * 100)}%`, background: shade(part) }} /></span>
        <span className="text-end font-medium tabular-nums">{percent(r.p, only)}</span>
      </button>
    </li>
  );
}

/** When the sure clues contradict each other: which one, taken less seriously, brings a country back? */
function Mend({ clues, halves, how, onMaybe }: { clues: Clue[]; halves: Halves; how: "people" | "same"; onMaybe: (id: string) => void }) {
  const ways = useMemo(() => clues.filter((c) => c.sure && HARD.has(c.kind)).map((c) => ({ c, best: odds(clues.map((o) => (o === c ? { ...o, sure: false } : o)), halves, how)[0] })).filter((w) => w.best.p > 0), [clues, halves, how]);
  if (!ways.length) return null;
  return (
    <ul className="space-y-2" data-testid="where-mend">
      {ways.map(({ c, best }) => <li key={c.id} className="flex items-center gap-3 text-[14px]"><button className="btn btn-sm" onClick={() => onMaybe(c.id)}>{tr("Set {0} to Maybe", c.label)}</button><span className="text-muted">{tr("Then {0} is first", best.country.name)}</span></li>)}
    </ul>
  );
}

function Next({ asks }: { asks: Ask[] }) {
  if (!asks.length) return <p className="text-[13px] leading-relaxed text-muted">{tr("Nothing in Trace's tables would narrow this down much more. Compare the top 3, or look for a phone number, a web address or a name of a town.")}</p>;
  return (
    <div className="space-y-4" data-testid="where-next">
      <p className="text-[13px] text-muted">{tr("These would tell you the most. Press what you see.")}</p>
      {asks.map((a) => (
        <div key={a.kind}>
          <h3 className="mb-1.5 text-[14px] font-semibold">{KIND[a.kind]}</h3>
          <div className="flex flex-wrap gap-1.5">
            {a.answers.map(({ value, share }) => (
              <button key={value} className="flex items-center gap-1.5 rounded-md border border-line-strong px-2.5 py-1 text-[13px] hover:border-accent" title={tr("Fits {0} of what is left", percent(share))} onClick={() => addClue({ kind: a.kind, value, label: valueName(a.kind, value) })}>
                {a.kind === "plug" && <Socket type={value} className="h-6 w-6" />}{valueName(a.kind, value)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Compare({ countries }: { countries: Country[] }) {
  const lists = countries.map(facts);
  const kinds = [...new Set(lists.flat().map((f) => f.kind))];
  const rows = kinds.map((k): [Kind, string[]] => [k, lists.map((l) => l.find((f) => f.kind === k)?.text ?? tr("Not known"))]).filter(([, t]) => new Set(t).size > 1);
  return (
    <table className="w-full min-w-[340px] table-fixed text-[13px]" data-testid="where-compare">
      <thead><tr><td className="w-[84px]" />{countries.map((c) => <th key={c.code} className="pb-2 ps-2 text-start align-bottom font-semibold" scope="col">{c.name}</th>)}</tr></thead>
      <tbody>{rows.map(([k, t]) => <tr key={k} className="border-t border-line align-top"><th className="py-1.5 text-start text-xs font-normal text-muted" scope="row">{KIND[k]}</th>{t.map((x, i) => <td key={i} className="py-1.5 ps-2 break-words">{x}</td>)}</tr>)}</tbody>
    </table>
  );
}

const times = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);
function effect(v: boolean | null, clue: Clue, by: number): string {
  if (v === false && clue.sure && HARD.has(clue.kind)) return tr("Rules it out");
  if (v === null) return tr("Not known");
  return by >= 1.15 ? tr("{0}× more likely", times(by)) : by <= 0.87 ? tr("{0}× less likely", times(1 / by)) : tr("Little effect");
}

function Card({ row, clues, halves, only, onClose }: { row: Odds; clues: Clue[]; halves: Halves; only: boolean; onClose: () => void }) {
  const c = row.country;
  return (
    <aside className="w-[min(400px,46%)] shrink-0 overflow-y-auto border-s border-line bg-panel p-5" aria-label={c.name} data-testid="where-card">
      <div className="mb-3 flex items-start gap-2"><h2 className="title flex-1 text-[26px] !leading-none">{c.name}{clues.length > 0 && <span className="text-accent"> {percent(row.p, only)}</span>}</h2><button className="btn btn-ghost btn-sm" aria-label={tr("Close")} onClick={onClose}><X className="h-4 w-4" /></button></div>
      {clues.length > 0 && (
        <ul className="mb-4 space-y-1.5 border-b border-line pb-4 text-[13px]" title={tr("Compared with the average country")}>
          {row.pull.map(({ clue: x, by }) => {
            const v = verdict(c, x, halves);
            return <li key={x.id} className="flex items-center gap-2">{v === null ? <CircleHelp className="h-4 w-4 shrink-0 text-faint" /> : v ? <Check className="h-4 w-4 shrink-0 text-ok" /> : <X className="h-4 w-4 shrink-0 text-danger" />}<span className="min-w-0 truncate" dir="auto" title={x.label}>{x.label}</span><span className="ms-auto shrink-0 text-muted">{effect(v, x, by)}</span></li>;
          })}
        </ul>
      )}
      <dl className="grid grid-cols-[118px_1fr] gap-x-3 gap-y-2 text-[13px]">
        {facts(c).map((f) => <div key={f.kind} className="contents"><dt className="text-muted">{KIND[f.kind]}</dt><dd className="flex min-w-0 flex-wrap items-center gap-1.5">{f.kind === "plug" && c.plugs?.map((p) => <Socket key={p} type={p} className="h-6 w-6" />)}<span className="min-w-0 break-words">{f.text}</span></dd></div>)}
      </dl>
    </aside>
  );
}
