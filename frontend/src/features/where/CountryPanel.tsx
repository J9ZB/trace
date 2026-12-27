import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Plus, X } from "lucide-react";
import { ErrorState, Field } from "@/components/ui";
import { get, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useUi } from "@/lib/stores";
import { MultiPick, type Option } from "@/components/MultiPick";
import { KIND, choices, endingCounts, foundLabel, readCode, valueName, values, webEnding, type Clue, type Kind } from "./clues";
import { ReadWords } from "./ReadWords";
import { PLUGS, Socket } from "./Socket";
import { addClue, choose, chosenOf, useWhere, useWhereState, whereNow, type ManyKind } from "./store";
import type { FoundClue } from "./types";
import { isolate, tr } from "@/lib/i18n";

export function useClues() {
  const { clues } = useWhereState();
  const set = useWhere((s) => s.set);
  const has = (id: string) => clues.some((c) => c.id === id);
  const remove = (id: string) => set({ clues: whereNow().clues.filter((c) => c.id !== id) });
  const add = addClue;
  const toggle = (c: Omit<Clue, "id" | "sure">) => (has(`${c.kind}:${c.value}`) ? remove(`${c.kind}:${c.value}`) : add(c));
  const setSure = (id: string, sure: boolean) => set({ clues: whereNow().clues.map((c) => (c.id === id ? { ...c, sure } : c)) });
  const pick = (kind: ManyKind, l: string[], any: boolean) => set({ clues: choose(whereNow().clues, kind, [...new Set(l)], any, (v) => valueName(kind, v)) });
  return { clues, has, add, pick, remove, toggle, setSure, clear: () => set({ clues: [] }) };
}
type Clues = ReturnType<typeof useClues>;

export function CountryPanel() {
  const c = useClues();
  return (
    <div className="space-y-6 p-5">
      <Chosen c={c} />
      <Found c={c} />
      <div className="space-y-5">
        <h2 className="text-[15px] font-semibold">{tr("Add a clue")}</h2>
        <Choice c={c} kind="side" name={tr("Cars drive on the")} options={[["L", tr("Left")], ["R", tr("Right")]]} />
        <Choice c={c} kind="half" name={tr("Half of the world")} options={[["N", tr("Northern")], ["S", tr("Southern")]]} hint={tr("Far from the equator, the noon sun stands in the south in the northern half and in the north in the southern half.")} />
        <Choice c={c} kind="hz" name={tr("Mains hum")} options={[["50", tr("50 Hz")], ["60", tr("60 Hz")]]} hint={tr("The Audio screen measures it in a recording.")} />
        <fieldset>
          <legend className="label">{tr("Socket on the wall")}</legend>
          <div className="grid grid-cols-5 gap-1.5">
            {PLUGS.map((p) => (
              <button key={p} className={`flex flex-col items-center gap-1 rounded-md border py-1.5 text-xs font-medium ${c.has(`plug:${p}`) ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg"}`} aria-pressed={c.has(`plug:${p}`)} aria-label={tr("Socket type {0}", p)} onClick={() => c.toggle({ kind: "plug", value: p, label: tr("Type {0}", p) })}>
                <Socket type={p} /> {p}
              </button>
            ))}
          </div>
        </fieldset>
        <Many c={c} kind="speech" name={tr("Languages")} first={tr("Search languages")} />
        <ReadWords has={(l) => chosenOf(c.clues, "speech").values.includes(l)} onUse={(l) => { const now = chosenOf(whereNow().clues, "speech"); c.pick("speech", [...now.values, l], now.any); }} onSeveral={(l) => c.pick("speech", l, true)} />
        <Many c={c} kind="script" name={tr("Letters on signs")} first={tr("Search alphabets")} />
        <Many c={c} kind="money" name={tr("Money")} first={tr("Name, code or sign, like $")} />
        <Typed c={c} kind="phone" name={tr("Phone number or code")} placeholder={tr("+974 or a whole number")} read={async (t) => { const r = await get<{ label: string; codes: string[] }>(`/api/where/phone?text=${encodeURIComponent(t)}`); return { value: r.label, label: r.label, fits: r.codes }; }} />
        <Typed c={c} kind="web" name={tr("Web address")} placeholder={tr("shop.qa or .qa")} read={async (t) => {
          const end = webEnding(t);
          if (!end) throw new Error(tr("This ending belongs to no single country, like .com or .org"));
          return { value: end, label: `.${end}`, sure: endingCounts(t) }; // .io or .tv on a sign is only a hint
        }} />
        <More title={tr("Road and traffic")} count={c.clues.filter((x) => ROAD.includes(x.kind)).length} testid="more-road">
          <Choice c={c} kind="warn" name={KIND.warn} options={named("warn")} />
          <Many c={c} kind="stop" name={KIND.stop} first={tr("Search words on stop signs")} />
          <Choice c={c} kind="line" name={KIND.line} options={named("line")} />
          <Choice c={c} kind="plate" name={KIND.plate} options={named("plate")} hint={tr("The colour behind the letters, on private cars.")} />
          <Choice c={c} kind="strip" name={KIND.strip} options={named("strip")} />
          <Choice c={c} kind="speed" name={KIND.speed} options={named("speed")} />
        </More>
        <More title={tr("Numbers and codes")} count={c.clues.filter((x) => CODES.some(([k]) => k === x.kind) || x.kind === "comma").length} testid="more-codes">
          <Choice c={c} kind="comma" name={tr("Decimal mark in prices")} options={named("comma")} />
          <Code c={c} />
        </More>
      </div>
    </div>
  );
}

function Chosen({ c }: { c: Clues }) {
  if (!c.clues.length) return <p className="text-[13px] leading-relaxed text-muted">{tr("Add everything you notice in the picture, the sound or the text. Each clue changes how likely every country is.")}</p>;
  return (
    <section>
      <div className="mb-1 flex items-baseline justify-between"><h2 className="text-[15px] font-semibold">{tr("Your clues")}</h2><button className="btn btn-ghost btn-sm" onClick={c.clear}>{tr("Remove all")}</button></div>
      <ul data-testid="clues">
        {c.clues.map((x) => (
          <li key={x.id} className="flex items-center gap-2 border-b border-line py-2">
            {x.kind === "plug" && <Socket type={x.value} className="h-7 w-7 shrink-0" />}
            <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium" dir="auto" title={x.label}>{x.label}</span><span className="block truncate text-xs text-muted" title={x.from}>{x.from ? tr("{0}, from {1}", KIND[x.kind], x.from) : KIND[x.kind]}</span></span>
            <button className={`btn btn-sm w-[60px] ${x.sure ? "" : "border-dashed text-warn"}`} aria-pressed={x.sure} aria-label={`${x.label}: ${x.sure ? tr("sure") : tr("maybe")}`} title={x.sure ? tr("You are sure. Press if you are not.") : tr("You are not sure, so this clue counts less. Press if you are sure.")} onClick={() => c.setSure(x.id, !x.sure)}>{x.sure ? tr("Sure") : tr("Maybe")}</button>
            <button className="btn btn-ghost btn-sm" aria-label={tr("Remove {0}", x.label)} title={tr("Remove")} onClick={() => c.remove(x.id)}><X className="h-3.5 w-3.5" /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const nameOf = ({ from: [at] }: FoundClue) => (at.kind === "post" && at.name === "Post" ? tr("Post") : at.name);
const sourceOf = (f: FoundClue) => (f.count > 1 ? tr("{0} and {1} more", nameOf(f) || tr("a note"), f.count - 1) : nameOf(f) || tr("a note"));
const foundId = (f: FoundClue) => `found:${f.kind}:${f.fits.join("")}`;

function Found({ c }: { c: Clues }) {
  const { data, error, refetch } = useQuery({ queryKey: ["where-clues"], queryFn: () => get<FoundClue[]>("/api/where/clues"), staleTime: 0 });
  const [all, setAll] = useState(false);
  const ui = useUi();
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const open = data?.filter((f) => !c.has(foundId(f))) ?? [];
  if (!open.length) return null;
  const use = (f: FoundClue) => c.add({ id: foundId(f), kind: f.kind, value: f.label, label: foundLabel(f), fits: f.fits, from: sourceOf(f) });
  return (
    <section>
      <div className="flex items-baseline justify-between"><h2 className="text-[15px] font-semibold">{tr("Found in your files")}</h2>{open.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => open.forEach(use)}>{tr("Use all")}</button>}</div>
      <p className="mb-1 text-xs text-muted">{tr("Read by Trace. Look at the place it comes from before you use one.")}</p>
      <ul data-testid="found-clues">
        {(all ? open : open.slice(0, 5)).map((f) => {
          const at = f.from[0];
          const label = foundLabel(f);
          const name = nameOf(f);
          const source = sourceOf(f);
          return (
            <li key={foundId(f)} className="flex items-center gap-2 border-b border-line py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium">{label} <span className="font-normal text-muted" dir="auto">{at.words}</span></span>
                {at.kind === "note" ? <span className="block truncate text-xs text-muted">{source}</span> : <button className="block max-w-full truncate text-xs text-muted underline decoration-line-strong underline-offset-2 hover:text-fg" title={tr("Open {0}", name)} onClick={() => (at.kind === "post" ? ui.setOpenPost(at.id) : ui.setOpenEvidence(at.id))}>{source}</button>}
              </span>
              <button className="btn btn-sm" aria-label={tr("Use {0}", label)} onClick={() => use(f)}><Plus className="h-3.5 w-3.5" />{tr(" Use")}</button>
            </li>
          );
        })}
      </ul>
      {open.length > 5 && <button className="btn btn-ghost btn-sm mt-1" onClick={() => setAll(!all)}>{all ? tr("Show fewer") : tr("Show {0}", plural(open.length - 5, "more clue"))}</button>}
    </section>
  );
}

function Choice({ c, kind, name, options, hint }: { c: Clues; kind: Kind; name: string; options: [string, string][]; hint?: string }) {
  return (
    <fieldset>
      <legend className="label">{name}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([value, label]) => <button key={value} className={`btn flex-1 whitespace-nowrap ${c.has(`${kind}:${value}`) ? "!border-accent !bg-accent/15" : ""}`} aria-pressed={c.has(`${kind}:${value}`)} onClick={() => c.toggle({ kind, value, label })}>{label}</button>)}
      </div>
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-muted">{hint}</p>}
    </fieldset>
  );
}

const ROAD: Kind[] = ["warn", "stop", "line", "plate", "strip", "speed"];
const named = (kind: Parameters<typeof values>[0]) => values(kind).map((v): [string, string] => [v, valueName(kind, v)]);

function More({ title, count, testid, children }: { title: string; count: number; testid: string; children: ReactNode }) {
  return (
    <details className="group border-t border-line pt-3" data-testid={testid}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[14px] font-semibold marker:hidden"><ChevronDown className="h-4 w-4 -rotate-90 text-muted transition-transform group-open:rotate-0 rtl:rotate-90" />{title}{count > 0 && <span className="rounded bg-blood px-1.5 text-xs text-white">{count}</span>}</summary>
      <div className="space-y-5 pt-4">{children}</div>
    </details>
  );
}

const sign = (code: string) => {
  try {
    const part = new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).formatToParts(1).find((p) => p.type === "currency")?.value ?? "";
    return part === code ? "" : part;
  } catch {
    return "";
  }
};
/** Two prices on one sign mostly mean "one of them", while two languages on a sign are both there. */
const START_ANY: Record<ManyKind, boolean> = { speech: false, script: false, money: true, stop: true };

function Many({ c, kind, name, first }: { c: Clues; kind: ManyKind; name: string; first: string }) {
  const options = useMemo((): Option[] => (kind === "stop" ? named("stop").map(([value, label]) => ({ value, label })) : choices(kind).map(([value, label]) => {
    const mark = kind === "money" ? sign(value) : "";
    return { value, label: kind === "money" ? `${label} (${isolate(mark ? `${value} ${mark}` : value)})` : label, also: `${value} ${mark}` };
  })), [kind]);
  const { values: chosen, any } = chosenOf(c.clues, kind);
  const toggle = (v: string) => {
    const now = chosenOf(whereNow().clues, kind);
    const next = now.values.includes(v) ? now.values.filter((x) => x !== v) : [...now.values, v];
    c.pick(kind, next, now.values.length > 1 ? now.any : START_ANY[kind]);
  };
  return (
    <div className="space-y-2" data-testid={`pick-${kind}`}>
      <div>
        {/* not a <label>: it would pass every click on to the first button inside, the one that removes a choice */}
        <span className="label">{name}</span>
        <MultiPick name={name} placeholder={first} options={options} chosen={chosen} onToggle={toggle} onSome={(l) => c.pick(kind, l, true)} />
      </div>
      {chosen.length > 1 && (
        <div className="flex rounded-md border border-line-strong p-0.5" role="radiogroup" aria-label={tr("How the choices in {0} count", name)}>
          {([[false, tr("All of these are there")], [true, tr("It is one of these")]] as const).map(([v, l]) => <button key={l} role="radio" aria-checked={any === v} className={`flex-1 rounded px-2 py-1 text-xs font-medium ${any === v ? "bg-raised text-fg" : "text-muted hover:text-fg"}`} onClick={() => c.pick(kind, chosen, v)}>{l}</button>)}
        </div>
      )}
    </div>
  );
}

type CodeKind = Parameters<typeof readCode>[0];
const CODES: [CodeKind, string, string][] = [
  ["bar", tr("Barcode"), tr("First 3 digits, or all of them")],
  ["car", tr("Country code on a car"), tr("Like D, GBZ or QAT")],
  ["plane", tr("Aircraft registration"), tr("Like A7-BCD")],
  ["ship", tr("Ship number (MMSI)"), tr("9 digits, or the first 3")],
  ["help", tr("Emergency number"), tr("Like 112 or 999")],
];

function Code({ c }: { c: Clues }) {
  const [kind, setKind] = useState<CodeKind>("bar");
  return (
    <div className="space-y-2">
      <Field label={tr("Kind of code")}><select className="input" value={kind} onChange={(e) => setKind(e.target.value as CodeKind)}>{CODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Typed key={kind} c={c} kind={kind} name={CODES.find(([k]) => k === kind)![1]} placeholder={CODES.find(([k]) => k === kind)![2]} read={(t) => {
        const r = readCode(kind, t);
        if (!r) return Promise.reject(new Error(tr("No country in Trace's table uses this code")));
        return Promise.resolve({ ...r, sure: kind === "help" });
      }} />
      {kind !== "help" && <p className="text-xs leading-relaxed text-muted">{tr("Goods, cars, ships and aircraft travel, so this starts as Maybe.")}</p>}
    </div>
  );
}

function Typed({ c, kind, name, placeholder, read }: { c: Clues; kind: Kind; name: string; placeholder: string; read: (t: string) => Promise<{ value: string; label: string; fits?: string[]; sure?: boolean }> }) {
  const [text, setText] = useState("");
  const [failed, setFailed] = useState("");
  const run = async () => {
    if (!text.trim()) return;
    const from = project.tag;
    try {
      const said = await read(text.trim());
      if (from !== project.tag) return; // another project was opened meanwhile
      c.add({ kind, ...said });
      setText("");
    } catch (e) {
      setFailed(errorMessage(e));
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <Field label={name}>
        <span className="flex gap-1.5"><input className="input flex-1" aria-label={name} maxLength={60} value={text} placeholder={placeholder} onChange={(e) => { setText(e.target.value); setFailed(""); }} /><button className="btn" disabled={!text.trim()}>{tr("Add")}</button></span>
      </Field>
      {failed && <p className="mt-1.5 text-xs text-danger" role="alert">{failed}</p>}
    </form>
  );
}
