import { useEffect, useMemo, useState } from "react";
import { Check, CircleHelp, X } from "lucide-react";
import { WorldMap, loadWorld, type Shape } from "@/components/WorldMap";
import { ErrorState, Loading } from "@/components/ui";
import { plural } from "@/lib/format";
import { KIND, facts, halvesOf, judge, verdict, type Clue, type Halves, type Row } from "./clues";
import { Socket } from "./Socket";
import { useWhereState } from "./store";

const FILL = { fits: "#e0202f", weak: "#8f4b4b", out: "#2c2122", none: "#6d5553" };

export function CountryView() {
  const { clues } = useWhereState();
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [over, setOver] = useState<Shape | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [goTo, setGoTo] = useState<Shape | null>(null);
  const load = () => {
    setError(null);
    loadWorld().then(setShapes, setError);
  };
  useEffect(load, []);
  const halves = useMemo(() => halvesOf(shapes ?? []), [shapes]);
  const rows = useMemo(() => judge(clues, halves), [clues, halves]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.country.id, r])), [rows]);
  const fit = rows.filter((r) => r.state === "fits");
  const weak = rows.filter((r) => r.state === "weak");
  const chosen = rows.find((r) => r.country.code === picked) ?? null;
  const shapeOf = (r: Row | null) => (r && shapes?.find((s) => s.id === r.country.id)) || null;
  const pick = (r: Row, move: boolean) => {
    setPicked(r.country.code);
    if (move) setGoTo(shapeOf(r));
  };
  const pointed = over ? byId.get(over.id ?? "") : undefined;

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden bg-well">
        {error ? <ErrorState error={error} onRetry={load} /> : !shapes ? <Loading label="Drawing the map" /> : (
          <WorldMap fill shapes={shapes} marked={(over ?? shapeOf(chosen))?.key ?? null} goTo={goTo} onOver={setOver} label="World map of the countries that fit" testid="where-world"
            ring={clues.length > 0 && fit.length <= 40 ? (s) => byId.get(s.id ?? "")?.state === "fits" : undefined}
            onPick={(s) => { const r = s && byId.get(s.id ?? ""); setPicked(r ? r.country.code : null); }}
            look={(s) => ({ fill: clues.length ? FILL[byId.get(s.id ?? "")?.state ?? "out"] : FILL.none })} />
        )}
        <p className="pointer-events-none absolute start-4 top-4 rounded-md bg-bg/90 px-3 py-2 text-[13px]" aria-live="polite" data-testid="where-point">
          {over ? <><b>{pointed?.country.name ?? over.name}</b>{clues.length > 0 && pointed ? `: ${pointed.state === "fits" ? "fits" : `against it: ${pointed.against.map((c) => c.label).join(", ")}`}` : ""}</> : <span className="text-muted">Point at a country, or click it for its facts</span>}
        </p>
      </div>
      <div className="flex h-[300px] shrink-0 border-t border-line">
        <section className="min-w-0 flex-1 overflow-y-auto p-5" aria-label="Countries">
          <h2 className="title text-[26px] !leading-none" data-testid="where-count">{!clues.length ? `${rows.length} countries and territories` : fit.length ? `${plural(fit.length, "place")} ${fit.length === 1 ? "fits" : "fit"}` : "No place fits every clue"}</h2>
          <p className="mt-1.5 mb-3 max-w-[70ch] text-[13px] text-muted">
            {!clues.length ? "Add a clue on the left to narrow it down." : fit.length ? "A list of what is possible, not proof. Signs, imported cars and roaming phones can mislead." : "Set the clue you trust least to Maybe, or remove it."}
          </p>
          {clues.length > 0 && <Names rows={fit} picked={picked} onPick={pick} testid="where-fits" />}
          {weak.length > 0 && <><h3 className="mt-4 mb-2 text-[13px] font-semibold">Only a Maybe clue speaks against</h3><Names rows={weak} picked={picked} onPick={pick} testid="where-weak" /></>}
        </section>
        {chosen && <Card row={chosen} clues={clues} halves={halves} onClose={() => setPicked(null)} />}
      </div>
    </div>
  );
}

function Names({ rows, picked, onPick, testid }: { rows: Row[]; picked: string | null; onPick: (r: Row, move: boolean) => void; testid: string }) {
  return (
    <ul className="flex flex-wrap gap-1.5" data-testid={testid}>
      {rows.map((r) => (
        <li key={r.country.code}>
          <button className={`rounded-md border px-2.5 py-1 text-[13px] ${picked === r.country.code ? "border-accent text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"}`} aria-pressed={picked === r.country.code} title={r.unknown.length ? `Not known here: ${r.unknown.map((c) => c.label).join(", ")}` : undefined} onClick={() => onPick(r, true)}>
            {r.country.name}{r.unknown.length > 0 && <span className="text-faint"> ?</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Card({ row, clues, halves, onClose }: { row: Row; clues: Clue[]; halves: Halves; onClose: () => void }) {
  const c = row.country;
  return (
    <aside className="w-[380px] shrink-0 overflow-y-auto border-s border-line bg-panel p-5" aria-label={c.name} data-testid="where-card">
      <div className="mb-3 flex items-start gap-2"><h2 className="title flex-1 text-[26px] !leading-none">{c.name}</h2><button className="btn btn-ghost btn-sm" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></button></div>
      {clues.length > 0 && (
        <ul className="mb-4 space-y-1.5 border-b border-line pb-4 text-[13px]">
          {clues.map((x) => {
            const v = verdict(c, x, halves);
            return <li key={x.id} className="flex items-center gap-2">{v === null ? <CircleHelp className="h-4 w-4 shrink-0 text-faint" /> : v ? <Check className="h-4 w-4 shrink-0 text-ok" /> : <X className="h-4 w-4 shrink-0 text-danger" />}<span dir="auto">{x.label}</span><span className="ms-auto text-muted">{v === null ? "Not known" : v ? "Fits" : "Does not fit"}</span></li>;
          })}
        </ul>
      )}
      <dl className="grid grid-cols-[118px_1fr] gap-x-3 gap-y-2 text-[13px]">
        {facts(c).map((f) => <div key={f.kind} className="contents"><dt className="text-muted">{KIND[f.kind]}</dt><dd className="flex flex-wrap items-center gap-1.5">{f.kind === "plug" && c.plugs?.map((p) => <Socket key={p} type={p} className="h-6 w-6" />)}{f.text}</dd></div>)}
      </dl>
    </aside>
  );
}
