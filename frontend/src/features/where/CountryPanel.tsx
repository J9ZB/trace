import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { ErrorState, Field } from "@/components/ui";
import { get, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useUi } from "@/lib/stores";
import { KIND, WORDS, choices, foundLabel, webEnding, type Clue, type Kind } from "./clues";
import { PLUGS, Socket } from "./Socket";
import { useWhere, useWhereState, whereNow } from "./store";
import type { FoundClue } from "./types";
import { tr } from "@/lib/i18n";

/** Only one answer can be true for these, so a new one takes the place of the old one. */
const SINGLE: Kind[] = ["side", "half", "hz"];

export function useClues() {
  const { clues } = useWhereState();
  const set = useWhere((s) => s.set);
  const has = (id: string) => clues.some((c) => c.id === id);
  const remove = (id: string) => set({ clues: whereNow().clues.filter((c) => c.id !== id) });
  const add = (c: Omit<Clue, "id" | "sure"> & { id?: string }) => {
    const id = c.id ?? `${c.kind}:${c.value}`;
    const now = whereNow().clues; // a phone code is looked up first, and another clue can come in meanwhile
    if (!now.some((o) => o.id === id)) set({ clues: [...now.filter((o) => !(SINGLE.includes(c.kind) && o.kind === c.kind)), { ...c, id, sure: !c.from }] });
  };
  const toggle = (c: Omit<Clue, "id" | "sure">) => (has(`${c.kind}:${c.value}`) ? remove(`${c.kind}:${c.value}`) : add(c));
  const setSure = (id: string, sure: boolean) => set({ clues: whereNow().clues.map((c) => (c.id === id ? { ...c, sure } : c)) });
  return { clues, has, add, remove, toggle, setSure, clear: () => set({ clues: [] }) };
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
        <Choice c={c} kind="hz" name={tr("Mains hum")} options={[["50", tr("50 Hz")], ["60", tr("60 Hz")]]} hint={tr("The Audio Lab measures it in a recording.")} />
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
        <Words c={c} kind="script" name={tr("Letters on signs")} first={tr("Choose an alphabet")} />
        <Words c={c} kind="speech" name={tr("Language")} first={tr("Choose a language")} />
        <Words c={c} kind="money" name={tr("Money")} first={tr("Choose a currency")} />
        <Typed c={c} kind="phone" name={tr("Phone number or code")} placeholder={tr("+974 or a whole number")} read={async (t) => { const r = await get<{ label: string; codes: string[] }>(`/api/where/phone?text=${encodeURIComponent(t)}`); return { value: r.label, label: r.label, fits: r.codes }; }} />
        <Typed c={c} kind="web" name={tr("Web address")} placeholder={tr("shop.qa or .qa")} read={async (t) => {
          const end = webEnding(t);
          if (!end) throw new Error(tr("This ending belongs to no single country, like .com or .org"));
          return { value: end, label: `.${end}` };
        }} />
      </div>
    </div>
  );
}

function Chosen({ c }: { c: Clues }) {
  if (!c.clues.length) return <p className="text-[13px] leading-relaxed text-muted">{tr("Add everything you notice in the picture, the sound or the text. Each clue removes countries from the map.")}</p>;
  return (
    <section>
      <div className="mb-1 flex items-baseline justify-between"><h2 className="text-[15px] font-semibold">{tr("Your clues")}</h2><button className="btn btn-ghost btn-sm" onClick={c.clear}>{tr("Remove all")}</button></div>
      <ul data-testid="clues">
        {c.clues.map((x) => (
          <li key={x.id} className="flex items-center gap-2 border-b border-line py-2">
            {x.kind === "plug" && <Socket type={x.value} className="h-7 w-7 shrink-0" />}
            <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium" dir="auto" title={x.label}>{x.label}</span><span className="block truncate text-xs text-muted" title={x.from}>{x.from ? tr("{0}, from {1}", KIND[x.kind], x.from) : KIND[x.kind]}</span></span>
            <button className={`btn btn-sm w-[60px] ${x.sure ? "" : "border-dashed text-warn"}`} aria-pressed={x.sure} aria-label={`${x.label}: ${x.sure ? tr("sure") : tr("maybe")}`} title={x.sure ? tr("Countries that do not fit are ruled out. Press if you are not sure.") : tr("Countries that do not fit stay on the map, darker. Press if you are sure.")} onClick={() => c.setSure(x.id, !x.sure)}>{x.sure ? tr("Sure") : tr("Maybe")}</button>
            <button className="btn btn-ghost btn-sm" aria-label={tr("Remove {0}", x.label)} title={tr("Remove")} onClick={() => c.remove(x.id)}><X className="h-3.5 w-3.5" /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const foundId = (f: FoundClue) => `found:${f.kind}:${f.fits.join("")}`;

function Found({ c }: { c: Clues }) {
  const { data, error, refetch } = useQuery({ queryKey: ["where-clues"], queryFn: () => get<FoundClue[]>("/api/where/clues"), staleTime: 0 });
  const [all, setAll] = useState(false);
  const ui = useUi();
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const open = data?.filter((f) => !c.has(foundId(f))) ?? [];
  if (!open.length) return null;
  return (
    <section>
      <h2 className="text-[15px] font-semibold">{tr("Found in your files")}</h2>
      <p className="mb-1 text-xs text-muted">{tr("Read by Trace. Look at the place it comes from before you use one.")}</p>
      <ul data-testid="found-clues">
        {(all ? open : open.slice(0, 5)).map((f) => {
          const at = f.from[0];
          const label = foundLabel(f);
          const name = at.kind === "post" && at.name === "Post" ? tr("Post") : at.name;
          const source = f.count > 1 ? tr("{0} and {1} more", name || tr("a note"), f.count - 1) : name || tr("a note");
          return (
            <li key={foundId(f)} className="flex items-center gap-2 border-b border-line py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium">{label} <span className="font-normal text-muted" dir="auto">{at.words}</span></span>
                {at.kind === "note" ? <span className="block truncate text-xs text-muted">{source}</span> : <button className="block max-w-full truncate text-xs text-muted underline decoration-line-strong underline-offset-2 hover:text-fg" title={tr("Open {0}", name)} onClick={() => (at.kind === "post" ? ui.setOpenPost(at.id) : ui.setOpenEvidence(at.id))}>{source}</button>}
              </span>
              <button className="btn btn-sm" aria-label={tr("Use {0}", label)} onClick={() => c.add({ id: foundId(f), kind: f.kind, value: f.label, label, fits: f.fits, from: source })}><Plus className="h-3.5 w-3.5" />{tr(" Use")}</button>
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
      <div className="flex gap-1.5">
        {options.map(([value, label]) => <button key={value} className={`btn flex-1 ${c.has(`${kind}:${value}`) ? "!border-accent !bg-accent/15" : ""}`} aria-pressed={c.has(`${kind}:${value}`)} onClick={() => c.toggle({ kind, value, label })}>{label}</button>)}
      </div>
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-muted">{hint}</p>}
    </fieldset>
  );
}

function Words({ c, kind, name, first }: { c: Clues; kind: "speech" | "script" | "money"; name: string; first: string }) {
  const list = useMemo(() => choices(kind), [kind]);
  return (
    <Field label={name}>
      <select className="input" aria-label={name} value="" onChange={(e) => c.add({ kind, value: e.target.value, label: WORDS[kind][e.target.value] })}>
        <option value="" disabled>{first}</option>
        {list.map(([k, v]) => <option key={k} value={k} disabled={c.has(`${kind}:${k}`)}>{v}</option>)}
      </select>
    </Field>
  );
}

function Typed({ c, kind, name, placeholder, read }: { c: Clues; kind: Kind; name: string; placeholder: string; read: (t: string) => Promise<{ value: string; label: string; fits?: string[] }> }) {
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
