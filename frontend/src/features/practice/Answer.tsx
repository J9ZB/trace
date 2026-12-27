import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Lock } from "lucide-react";
import { Field } from "@/components/ui";
import { pinTitle, shapeTitle, type MapInfo, type Project } from "@/features/landmark/types";
import { clock } from "@/features/sun/model";
import type { SavedCheck } from "@/features/sun/types";
import { titleOf, type Viewpoint } from "@/features/terrain/types";
import { get, post, project } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { formatLength, type LonLat } from "@/lib/geo";
import { formatTime } from "@/lib/time";
import { draftOf, doubtful, parsePlace, spentText, valueOf, type Draft } from "./model";
import { PlaceMap } from "./PlaceMap";
import { LEVELS, UNITS, VERDICTS, type Exercise, type Kind, type Level, type Task, type Value, type Verdict } from "./types";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

export type Send = (method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) => Promise<Exercise | null>;
const at = (v: Value | null): LonLat | null => (v?.lat !== undefined && v.lon !== undefined ? [v.lon, v.lat] : null);

/** The boxes for one kind of answer. `onSettle` is called when what is typed is complete and may be saved. */
function ValueInput({ kind, draft, onChange, onSettle, name }: { kind: Kind; draft: Draft; onChange: (d: Draft) => void; onSettle: (d: Draft) => void; name: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const find = async () => {
    const text = draft.place.trim();
    if (!text || parsePlace(text)) return onSettle(draft);
    setBusy(true);
    setFailed("");
    try {
      const [p] = await post<{ lat: number; lon: number }[]>("/api/landmark/search", { text, near: null });
      const next = { ...draft, place: `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}` };
      onChange(next);
      onSettle(next);
    } catch (e) {
      setFailed(errorMessage(e));
    }
    setBusy(false);
  };
  const leave = () => onSettle(draft);
  const enter = (e: React.KeyboardEvent) => e.key === "Enter" && leave();
  if (kind === "coordinates")
    return (
      <div>
        <Field label={name}>
          <span className="flex gap-2">
            <input dir="auto" className="input min-w-0 flex-1 tabular-nums" value={draft.place} placeholder={tr("Coordinates, map link or name")} onChange={(e) => { setFailed(""); onChange({ ...draft, place: e.target.value }); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }} onBlur={() => (parsePlace(draft.place) || !draft.place.trim()) && leave()} />
            {draft.place.trim() && !parsePlace(draft.place) && <button type="button" className="btn" disabled={busy} onClick={() => void find()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : tr("Find")}</button>}
          </span>
        </Field>
        {failed && <p className="mt-1 text-xs text-danger" role="alert">{failed}</p>}
      </div>
    );
  if (kind === "datetime")
    return (
      <div onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && leave()}>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("Date")}><input type="date" className="input" value={draft.date} onChange={(e) => onChange({ ...draft, date: e.target.value })} /></Field>
          <Field label={tr("Time")}><input type="time" className="input" value={draft.time} onChange={(e) => onChange({ ...draft, time: e.target.value })} /></Field>
        </div>
        <p className="mt-1 text-xs text-muted">{tr("One of the two is enough. Use the clock of the place.")}</p>
      </div>
    );
  if (kind === "name") return <Field label={name}><input dir="auto" className="input" maxLength={2000} value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} onBlur={leave} onKeyDown={enter} /></Field>;
  return (
    <div className="grid grid-cols-[1fr_96px] gap-3" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && leave()}>
      <Field label={name}><input className="input tabular-nums" inputMode="decimal" value={draft.value} onChange={(e) => onChange({ ...draft, value: e.target.value })} onKeyDown={enter} /></Field>
      <Field label={tr("Unit")}><select className="input" value={draft.unit} onChange={(e) => onChange({ ...draft, unit: e.target.value })}>{UNITS[kind]!.map((u) => <option key={u}>{u}</option>)}</select></Field>
      {doubtful(draft.value) && <p className="col-span-2 -mt-1 text-[13px] text-warn" role="alert">{tx("{0} can be read in two ways. Write {1} or {2}.", draft.value.trim(), draft.value.trim().replace(",", ""), draft.value.trim().replace(",", "."))}</p>}
    </div>
  );
}

/** What was found on the map, on the Sun screen and in Terrain, when it fits this kind of question. */
function FromTools({ kind, onUse }: { kind: Kind; onUse: (d: Partial<Draft>) => void }) {
  const { data } = useQuery({
    queryKey: ["practice-landmark"],
    queryFn: async () => Promise.all((await get<MapInfo[]>("/api/landmark/maps")).slice(0, 20).map((m) => get<Project>(`/api/landmark/maps/${m.id}`))),
    staleTime: 0,
    enabled: kind !== "datetime",
  });
  const sun = useQuery({ queryKey: ["sun-saved"], queryFn: () => get<SavedCheck[]>("/api/sun/saved"), enabled: kind === "datetime" || kind === "coordinates" });
  const views = useQuery({ queryKey: ["terrain-viewpoints"], queryFn: () => get<Viewpoint[]>("/api/terrain/viewpoints"), enabled: kind === "coordinates" });
  const place = (lat: number, lon: number): Partial<Draft> => ({ place: `${lat.toFixed(6)}, ${lon.toFixed(6)}` });
  const found: [string, Partial<Draft>][] = (data ?? []).flatMap((m) =>
    kind === "coordinates" ? m.pins.map((p): [string, Partial<Draft>] => [pinTitle(p), place(p.lat, p.lon)])
      : kind === "distance" ? m.shapes.filter((s) => s.kind !== "area" && s.measure.total_m).map((s): [string, Partial<Draft>] => [`${shapeTitle(s, m.pins)}, ${formatLength(s.measure.total_m!)}`, { value: String(+s.measure.total_m!.toFixed(1)), unit: "m" }])
        : kind === "speed" ? m.shapes.flatMap((s): [string, Partial<Draft>][] => (s.measure.speed ? [[`${shapeTitle(s, m.pins)}, ${s.measure.speed.km_h.toFixed(1)} km/h`, { value: String(+s.measure.speed.km_h.toFixed(2)), unit: "km/h" }]] : [])) : []);
  if (kind === "coordinates") {
    for (const v of views.data ?? []) found.push([tr("Viewpoint {0}", titleOf(v)), place(v.lat, v.lon)]);
    for (const s of sun.data ?? []) if (s.kind !== "places" && s.inputs.lat != null && s.inputs.lon != null) found.push([tr("Sun: {0}", s.name), place(s.inputs.lat, s.inputs.lon)]);
  }
  if (kind === "datetime")
    for (const s of sun.data ?? []) {
      const date = s.inputs.date ?? "";
      if (s.kind === "times") for (const t of s.result.times ?? []) found.push([`${tr("Sun: {0}", s.name)}, ${t.best.slice(0, 10)} ${clock(t.best)}`, { date: t.best.slice(0, 10), time: clock(t.best) }]);
      else if (s.inputs.time) found.push([`${tr("Sun: {0}", s.name)}, ${date} ${s.inputs.time.slice(0, 5)}`, { date, time: s.inputs.time.slice(0, 5) }]);
    }
  if (!found.length) return null;
  return (
    <select className="input" value="" aria-label={tr("Take it from another screen")} onChange={(e) => e.target.value && onUse(found[Number(e.target.value)][1])}>
      <option value="">{tr("Take it from another screen…")}</option>
      {found.map(([label], i) => <option key={i} value={i}>{label}</option>)}
    </select>
  );
}

function LockButton({ disabled, onLock }: { disabled: boolean; onLock: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <button className={`btn btn-lg w-full ${sure ? "btn-primary" : ""}`} disabled={disabled} onBlur={() => setSure(false)} onClick={() => (sure ? onLock() : setSure(true))}>
      <Lock className="h-4 w-4" /> {sure ? tr("Press again: it cannot be changed after") : tr("Lock my answer")}
    </button>
  );
}

export function Answer({ task, zone, send, storeTime }: { task: Task; zone: string; send: Send; storeTime: () => Promise<void> }) {
  const [draft, setDraft] = useState(() => draftOf(task.kind, task.answer));
  const [real, setReal] = useState(() => draftOf(task.kind, task.solution));
  const [verdict, setVerdict] = useState<Verdict | null>(task.result?.verdict ?? null);
  const [lesson, setLesson] = useState(task.lesson);
  const [editing, setEditing] = useState(false);
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = !!task.locked_at;
  const solved = !!task.solution_at && !editing;
  const mine = valueOf(task.kind, draft);
  const truth = valueOf(task.kind, real);
  const last = useRef(JSON.stringify([mine, task.sure])); // what the server has
  const level = useRef(task.sure); // the newest choice, also while an older save is on its way
  const line = useRef<Promise<boolean>>(Promise.resolve(true));
  const tag = useRef(project.tag); // after a change of project the same number is another question

  const run = async (...a: Parameters<Send>) => {
    setBusy(true);
    const r = await send(...a);
    setBusy(false);
    return r;
  };
  /** One at a time: a slower older save must not overtake a newer one. */
  const save = (d: Draft, sure = level.current): Promise<boolean> => {
    let value = valueOf(task.kind, d);
    if (locked) return Promise.resolve(true);
    if (!value && Object.values(task.kind === "coordinates" ? { p: d.place } : task.kind === "name" ? { t: d.text } : task.kind === "datetime" ? { d: d.date, t: d.time } : { v: d.value }).some((x) => x.trim())) {
      if (sure === level.current) return Promise.resolve(true); // half typed
      value = JSON.parse(last.current)[0];
    }
    level.current = sure;
    const now = JSON.stringify([value, sure]);
    line.current = line.current.then(async () => {
      if (now === last.current) return true;
      const ok = project.tag === tag.current && !!(await run("PUT", `/api/practice/tasks/${task.id}/answer`, { value, sure }));
      if (ok) last.current = now;
      else if (level.current === sure) level.current = JSON.parse(last.current)[1];
      return ok;
    });
    return line.current;
  };
  // typed but the page is left before the box was
  const pending = useRef(() => {});
  pending.current = () => void (mine && project.tag === tag.current && save(draft));
  useEffect(() => () => pending.current(), []);

  const lock = async () => {
    if (!(await save(draft))) return;
    await storeTime(); // the lock keeps the time spent until now
    await run("POST", `/api/practice/tasks/${task.id}/lock`);
  };
  const check = async () => {
    if (await run("PUT", `/api/practice/tasks/${task.id}/solution`, { value: truth, ...(task.kind === "name" ? { verdict } : {}), lesson: lesson.trim() })) setEditing(false);
  };
  const place = task.kind === "coordinates" ? (mine as { lat: number; lon: number } | null) : null;
  const block = (title: string, body: ReactNode) => <section className="space-y-3 border-t border-line pt-4"><h3 className="text-[15px] font-semibold">{title}</h3>{body}</section>;

  return (
    <div className="space-y-5" data-testid="answer">
      {task.result && !editing && (
        <div data-testid="result">
          <div className="title text-[44px] !leading-[0.95] text-accent">{task.result.verdict ? VERDICTS[task.result.verdict] : serverText(task.result.text)}</div>
          {task.locked_spent_s !== null && <p className="mt-2 text-[13px] text-muted">{tx("Answered after {0}{1}{2}.", spentText(task.locked_spent_s), task.hints.length ? tr(", with {0}", plural(task.hints.length, "hint")) : tr(", without hints"), task.sure ? tr(". You were {0}", LEVELS[task.sure].toLowerCase()) : "")}</p>}
        </div>
      )}
      <section className="space-y-3">
        <h3 className="text-[15px] font-semibold">{tr("Your answer")}</h3>
        {locked ? (
          <>
            {task.kind === "coordinates" && <PlaceMap mine={at(task.answer)} real={at(task.solution)} />}
            <p className="text-[17px] break-words tabular-nums" dir="auto">{task.answer?.text}</p>
            <p className="text-[13px] text-muted">{tx("Locked {0}{1}", formatTime(task.locked_at, zone), task.sure && !task.result ? `, ${LEVELS[task.sure].toLowerCase()}` : "")}</p>
          </>
        ) : (
          <>
            {task.kind === "coordinates" && <PlaceMap mine={place ? [place.lon, place.lat] : null} real={null} onPick={([lon, lat]) => { const d = { ...draft, place: `${lat.toFixed(6)}, ${lon.toFixed(6)}` }; setDraft(d); void save(d); }} />}
            <ValueInput kind={task.kind} draft={draft} onChange={setDraft} onSettle={(d) => void save(d)} name={tr("Answer")} />
            {["coordinates", "distance", "speed", "datetime"].includes(task.kind) && <FromTools kind={task.kind} onUse={(p) => { const d = { ...draft, ...p }; setDraft(d); void save(d); }} />}
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={tr("How sure are you?")}>
              {(Object.keys(LEVELS) as Level[]).map((l) => <button key={l} role="radio" aria-checked={task.sure === l} className={`btn btn-sm ${task.sure === l ? "border-accent text-accent" : ""}`} onClick={() => void save(draft, l)}>{LEVELS[l]}</button>)}
            </div>
            <LockButton disabled={!mine || busy} onLock={() => void lock()} />
            <p className="text-xs text-muted">{tr("Lock it before you read the solution. After that Trace compares the two.")}</p>
          </>
        )}
      </section>

      {locked && (solved ? block(tr("Solution"), (
        <>
          <p className="text-[17px] break-words tabular-nums" dir="auto">{task.solution?.text}</p>
          {task.lesson && <div><span className="label">{tr("What you learned")}</span><p className="text-[14px] whitespace-pre-wrap" dir="auto">{task.lesson}</p></div>}
          <button className="btn btn-sm" onClick={() => { setReal(draftOf(task.kind, task.solution)); setLesson(task.lesson); setEditing(true); }}>{tr("Correct the solution or the note")}</button>
        </>
      )) : block(tr("Solution"), (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void check(); }}>
          <p className="text-[13px] text-muted">{tr("Read the solution on the exercise page and enter it here.")}</p>
          <ValueInput kind={task.kind} draft={real} onChange={setReal} onSettle={() => undefined} name={tr("What it really is")} />
          {task.kind === "name" && (
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={tr("Was your answer right?")}>
              {(Object.keys(VERDICTS) as Verdict[]).map((k) => <button key={k} type="button" role="radio" aria-checked={verdict === k} className={`btn btn-sm ${verdict === k ? "border-accent text-accent" : ""}`} onClick={() => setVerdict(k)}>{VERDICTS[k]}</button>)}
            </div>
          )}
          <Field label={tr("What did you learn? (optional)")}><textarea dir="auto" className="input min-h-[72px]" maxLength={5000} value={lesson} placeholder={tr("For example: a clue you missed")} onChange={(e) => setLesson(e.target.value)} /></Field>
          <div className="flex gap-2">
            <button className="btn btn-primary" disabled={busy || !truth || (task.kind === "name" && !verdict)}>{tr("Compare")}</button>
            {editing && <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>{tr("Cancel")}</button>}
          </div>
        </form>
      )))}

      {(!locked || task.hints.length > 0) && block(tr("Hints you used"), (
        <>
          {task.hints.length > 0 && <ol className="list-decimal space-y-1 ps-5 text-[13.5px]">{task.hints.map((h) => <li key={h.at} dir="auto">{h.text}</li>)}</ol>}
          {!locked && (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (hint.trim()) void run("POST", `/api/practice/tasks/${task.id}/hints`, { text: hint.trim() }).then((ok) => ok && setHint("")); }}>
              <input dir="auto" className="input min-w-0 flex-1" maxLength={2000} value={hint} onChange={(e) => setHint(e.target.value)} placeholder={tr("What the hint told you")} aria-label={tr("What the hint told you")} />
              <button className="btn" disabled={busy || !hint.trim()}>{tr("Note it")}</button>
            </form>
          )}
        </>
      ))}
    </div>
  );
}
