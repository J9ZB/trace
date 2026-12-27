import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Map as MlMap } from "maplibre-gl";
import { Camera, Crosshair, Lightbulb, Pencil, Save, Trash2 } from "lucide-react";
import { BASES, type Base } from "@/components/baseMap";
import { PlaceSearch } from "@/components/PlaceSearch";
import { Field } from "@/components/ui";
import { PhotoDialog } from "@/features/landmark/dialogs";
import { SendClue } from "@/features/practice/SendClue";
import { PinButton } from "@/features/pinned/PinButton";
import { api, get, post, project } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast } from "@/lib/stores";
import { dayOf, formatTime } from "@/lib/time";
import { checkBody, clock, minuteText, num, photoBody, reopen, useSun } from "./model";
import { PhotoMarker } from "./PhotoMarker";
import { Readout, clueText } from "./Readout";
import { direction } from "./SunDial";
import { SunMap } from "./SunMap";
import type { CheckBody, DayResult, How, Inputs, ManyDays, Measured, OneDay, PhotoInfo, PhotoMarks, PlacesResult, Question, SavedCheck } from "./types";
import { tr, tx } from "@/lib/i18n";

const QUESTIONS: [Question, string, string][] = [
  ["day", tr("Sun position"), tr("For a place and a time")],
  ["times", tr("Find the time"), tr("From a place and a shadow")],
  ["places", tr("Find the place"), tr("From an exact time and a shadow")],
];
const HOWS: [How, string][] = [["lengths", tr("Lengths")], ["photo", tr("On a photo")], ["height", tr("Sun height")]];

/** The value after it stood still for a moment, so dragging the clock does not ask a hundred questions. */
function useSettled<T>(value: T, ms = 120): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Answers are kept per question asked; the last one stays on screen while the next is computed. */
function useCheck<T>(kind: Question, body: CheckBody | null) {
  const key = useSettled(body ? JSON.stringify(body) : "");
  return useQuery({
    queryKey: ["sun-check", kind, key],
    queryFn: () => post<T>("/api/sun/check", { kind, ...(JSON.parse(key) as CheckBody) }),
    enabled: !!key && !!body,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: false,
  });
}

const samePhoto = (key: string, now: { evidence_id: number; frame: number | null }) => {
  if (!key) return false;
  const then = JSON.parse(key) as { evidence_id: number; frame: number | null };
  return then.evidence_id === now.evidence_id && then.frame === now.frame;
};

export function SunPage() {
  // photos of another project have other numbers, so its inputs are dropped before the first look
  useState(() => useSun.getState().tag !== project.tag && useSun.getState().set({}));
  const { v, set } = useSun();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [base, setBase] = useState<Base>("satellite");
  const [drawing, setDrawing] = useState(false);
  const [dialog, setDialog] = useState<"choose" | "mark" | "clue" | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const zones = useQuery({ queryKey: ["timezones"], queryFn: () => get<string[]>("/api/cases/timezones"), staleTime: Infinity });
  const saved = useQuery({ queryKey: ["sun-saved"], queryFn: () => get<SavedCheck[]>("/api/sun/saved") });

  const place = v.lat !== null && v.lon !== null ? ([v.lon, v.lat] as [number, number]) : null;
  const go = (lat: number, lon: number, zoom: number) => map.current?.jumpTo({ center: [lon, lat], zoom });

  const asked = useRef(0);
  const setPlace = (lat: number, lon: number, zoom?: number) => {
    const guess = useSun.getState().v.tzFrom !== "";
    set({ lat: +lat.toFixed(6), lon: +lon.toFixed(6) });
    if (zoom) go(lat, lon, zoom);
    const turn = ++asked.current;
    if (guess)
      void post<{ zone: string; city: string; km: number }>("/api/sun/zone", { lat, lon }).then((z) => {
        if (turn === asked.current && useSun.getState().v.tzFrom !== "") set({ tz: z.zone, tzFrom: tr("A guess from the nearest listed city, {0}, {1} km away. Change it if there is a border in between.", z.city, z.km) });
      }, () => undefined);
  };

  // opened from the map or from a photo
  useEffect(() => {
    const [lat, lon, ev] = [params.get("lat"), params.get("lon"), params.get("evidence")];
    if (lat === null && ev === null) return;
    if (lat !== null && lon !== null && Number.isFinite(+lat) && Number.isFinite(+lon)) setPlace(+lat, +lon, ready ? 17 : undefined);
    if (ev !== null && Number(ev)) {
      choose(Number(ev), params.get("frame") === null ? null : Number(params.get("frame")));
      if (v.question === "day") set({ question: "times" });
    }
    setParams({}, { replace: true });
    // read once for every address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  // opened from the pinned list
  useEffect(() => {
    const c = saved.data?.find((x) => x.id === Number(params.get("check")));
    if (!c || !ready) return;
    open(c);
    setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, saved.data, ready]);
  const zoomOf = (q: Question) => (q === "places" ? 1.6 : 17);
  useEffect(() => {
    if (ready && place) go(place[1], place[0], zoomOf(v.question));
    // where the map starts; later it only moves when asked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const choose = (id: number, frame: number | null) => {
    const photo: PhotoMarks = { evidence_id: id, frame, name: "", base: null, top: null, tip: null, horizon: null, fov: "", fovError: "", heading: "", headingError: "" };
    set({ how: "photo", photo });
    setDialog("mark");
  };
  const info = useQuery({
    queryKey: ["sun-photo", v.photo?.evidence_id, v.photo?.frame ?? null],
    queryFn: () => get<PhotoInfo>(`/api/sun/photo/${v.photo!.evidence_id}${v.photo!.frame !== null ? `?frame=${v.photo!.frame}` : ""}`),
    enabled: !!v.photo,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const known = info.data?.id === v.photo?.evidence_id ? info.data : undefined;
  useEffect(() => {
    const p = useSun.getState().v.photo;
    if (!known || !p) return;
    const { fov, heading } = known.hints;
    // a photo opened right after it came in: its details are read a moment later
    const guessed = p.fov === "65" && p.fovError === "20";
    if (p.fovError && !(guessed && fov)) return;
    set({ photo: { ...p, name: known.name, fov: String(fov ?? 65), fovError: fov ? "5" : "20", ...(p.heading.trim() ? {} : { heading: heading === null ? "" : String(heading), headingError: "15" }) } });
  }, [known, set]);

  const marks = useMemo(() => photoBody(v.photo), [v.photo]);
  const marksKey = useSettled(marks ? JSON.stringify(marks) : "");
  const measure = useQuery({ queryKey: ["sun-measure", marksKey], queryFn: () => post<Measured>("/api/sun/measure", JSON.parse(marksKey)), enabled: !!marksKey && !!marks, placeholderData: (old, q) => (marks && samePhoto(String(q?.queryKey[1] ?? ""), marks) ? old : undefined), staleTime: Infinity, retry: false });
  // while a point is dragged the last result stays, but never the result of another photo, and it is not saved
  const measured = marks && !measure.error && samePhoto(marksKey, marks) ? measure.data ?? null : null;
  const settled = v.question === "day" || v.how !== "photo" || (!!marks && marksKey === JSON.stringify(marks) && !measure.isPlaceholderData);

  const body = checkBody(v, measured);
  const problem = typeof body === "string" ? body : v.how === "photo" && v.question !== "day" && measure.error ? errorMessage(measure.error) : "";
  const sent = typeof body === "string" || problem ? null : body;
  // the sundial and the day curve go with every question about a known place on one day
  const dayBody = place && v.question !== "places" ? checkBody({ ...v, question: "day", time: v.time || "12:00" }, null) : null;
  const day = useCheck<DayResult>("day", dayBody && typeof dayBody !== "string" ? dayBody : null);
  const times = useCheck<OneDay | ManyDays>("times", v.question === "times" ? sent : null);
  const places = useCheck<PlacesResult>("places", v.question === "places" ? sent : null);
  const active = { day, times, places }[v.question];
  const dayNow = dayBody ? day.data ?? null : null;
  const timesNow = v.question === "times" && sent && !times.error ? times.data ?? null : null;
  const placesNow = v.question === "places" && sent && !places.error ? places.data ?? null : null;

  // the clock follows the answer, so the dial on the map shows the shadow that was found
  const answer = timesNow?.kind === "day" ? timesNow.times.map((t) => t.best).join() : "";
  useEffect(() => {
    if (!answer) return;
    const now = useSun.getState().v.time;
    const all = answer.split(",").map(clock);
    if (!all.includes(now)) set({ time: all[0] });
  }, [answer, set]);

  const ask = (q: Question) => {
    setDrawing(false);
    set({ question: q });
    if (q === "places" && v.question !== "places") go(20, v.lon ?? 25, 1.4);
    else if (q !== "places" && v.question === "places" && v.lat !== null) go(v.lat, v.lon!, 17);
  };
  const save = async () => {
    if (!sent) return;
    setBusy(true);
    try {
      const auto = { day: tr("Sun on"), times: tr("Time on"), places: tr("Places on") }[v.question];
      await post("/api/sun/saved", { ...sent, kind: v.question, name: name.trim() || `${auto} ${v.date}${v.question === "times" ? "" : ` ${v.time}`}` });
      setName("");
      toast.success(tr("Saved"));
      await qc.invalidateQueries({ queryKey: ["sun-saved"] });
    } catch (e) {
      toast.error(tr("Could not save"), errorMessage(e));
    }
    setBusy(false);
  };
  const open = (c: SavedCheck) => {
    const next = reopen(c);
    setDrawing(false);
    set(next);
    if (next.question === "places") go(20, next.lon ?? 25, 1.4);
    else if (next.lat !== null) go(next.lat, next.lon!, 17);
  };
  const remove = async (c: SavedCheck) => {
    try {
      await api(`/api/sun/saved/${c.id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: ["sun-saved"] });
    } catch (e) {
      toast.error(tr("Could not delete"), errorMessage(e));
    }
  };

  return (
    <div className="flex h-full min-w-0">
      <div className="flex w-[392px] shrink-0 flex-col overflow-y-auto border-e border-line bg-bg" data-testid="sun-panel">
        <h1 className="sr-only">{tr("Sun and shadow")}</h1>
        <div className="border-b border-line p-5 pb-3" role="radiogroup" aria-label={tr("What do you want to know?")}>
          {QUESTIONS.map(([q, title, sub]) => (
            <button key={q} role="radio" aria-checked={v.question === q} onClick={() => ask(q)} className="group block w-full py-2 text-start">
              <span className={`title block text-[32px] !leading-none transition-colors ${v.question === q ? "!text-accent" : "!text-faint group-hover:!text-fg"}`}>{title}</span>
              {v.question === q && <span className="mt-1.5 block text-[13px] text-muted">{sub}</span>}
            </button>
          ))}
        </div>
        <div className="space-y-5 p-5">
          <PlaceSearch label={v.question === "places" ? tr("Check one place (optional)") : tr("Place")} lat={v.lat} lon={v.lon} testid="sun-place" onFound={(lat, lon) => setPlace(lat, lon, v.question === "places" ? undefined : 17)} />
          <When v={v} set={set} zones={zones.data} />
          {v.question !== "day" && (
            <ShadowInputs v={v} set={set} measured={measured} error={marks ? measure.error : null} info={known} drawing={drawing}
              onDraw={() => { setDrawing(!drawing); if (!drawing && (map.current?.getZoom() ?? 0) < 12 && place) go(place[1], place[0], 18); }}
              onChoose={() => setDialog("choose")} onMark={() => setDialog("mark")} onPlace={(lat, lon) => setPlace(lat, lon, v.question === "places" ? undefined : 17)} />
          )}
          {sent && !active.error && (
            <div className="space-y-2 border-t border-line pt-4">
              <div className="flex gap-2">
                <input className="input min-w-0 flex-1" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={tr("Name of this check")} aria-label={tr("Name of this check")} onKeyDown={(e) => e.key === "Enter" && !busy && settled && void save()} />
                <button className="btn" disabled={busy || !settled} onClick={() => void save()}><Save className="h-4 w-4" />{tr(" Save")}</button>
              </div>
              <button className="btn btn-sm" disabled={!settled || !active.data || active.isPlaceholderData} onClick={() => setDialog("clue")}><Lightbulb className="h-3.5 w-3.5" />{tr(" Use as a clue in an exercise")}</button>
            </div>
          )}
          {!!saved.data?.length && (
            <div className="border-t border-line pt-4">
              <h2 className="mb-1 text-[15px] font-semibold">{tr("Saved")}</h2>
              <ul data-testid="sun-saved">
                {saved.data.map((c) => (
                  <li key={c.id} className="flex items-center gap-1">
                    <button className="min-w-0 flex-1 rounded-md px-2 py-2 text-start hover:bg-raised" onClick={() => open(c)}>
                      <span className="block truncate text-[13.5px] font-medium">{c.name}</span>
                      <span className="block truncate text-xs text-muted tabular-nums">{shortResult(c)}</span>
                    </button>
                    <PinButton kind="sun" id={c.id} small />
                    <button className="btn btn-ghost btn-sm" aria-label={tr("Delete {0}", c.name)} title={tr("Delete")} onClick={() => void remove(c)}><Trash2 className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1 overflow-hidden bg-well">
          <SunMap place={place} day={dayNow} band={placesNow} base={base} drawing={drawing} onMap={(m) => { map.current = m; setReady(!!m); }} onPlace={([lon, lat]) => setPlace(lat, lon)}
            onShadow={([lon, lat], m, bearing) => {
              setDrawing(false);
              setPlace(lat, lon);
              set({ direction: bearing.toFixed(1), directionError: "3", ...(v.how === "lengths" ? { shadow: m.toFixed(2) } : {}) });
            }}>
            <div className="absolute top-3 end-3 z-20 flex rounded-md border border-line-strong bg-panel p-0.5" role="radiogroup" aria-label={tr("Map")}>
              {BASES.map((b) => <button key={b.v} role="radio" aria-checked={base === b.v} className={`rounded px-2.5 py-1.5 text-xs font-medium ${base === b.v ? "bg-raised text-fg" : "text-muted hover:text-fg"}`} onClick={() => setBase(b.v)}>{b.l}</button>)}
            </div>
            {place && <button className="btn btn-sm absolute top-3 start-3 z-20 bg-panel" onClick={() => go(place[1], place[0], v.question === "places" ? 5 : 17)}><Crosshair className="h-3.5 w-3.5" />{tr(" Go to the place")}</button>}
          </SunMap>
        </div>
        <Readout question={v.question} waiting={active.isFetching && !active.data} problem={problem} error={sent || v.question === "day" ? active.error : null} day={dayNow} times={timesNow} places={placesNow} here={place}
          onTime={(time) => set({ time })} onDay={(date, m) => set({ range: false, date, ...(m !== null ? { time: minuteText(Math.min(1439, m)) } : {}) })} />
      </div>

      {dialog === "choose" && <PhotoDialog whole start={null} onClose={() => setDialog(null)} onUse={(c) => choose(c.evidence_id, c.frame)} />}
      {dialog === "mark" && v.photo && (
        <PhotoMarker key={v.photo.evidence_id} marks={v.photo} info={known} measured={measured} error={marks ? measure.error : info.error} onChange={(p) => { const now = useSun.getState().v.photo; if (now) set({ photo: { ...now, ...p } }); }} onOther={() => setDialog("choose")} onClose={() => setDialog(null)} />
      )}
      {dialog === "clue" && (
        <SendClue onClose={() => setDialog(null)} start={{ ...clueText(v, dayNow, timesNow, placesNow), ...(v.question !== "day" && v.how === "photo" && v.photo ? { evidence_id: v.photo.evidence_id, frame: v.photo.frame } : {}) }} />
      )}
    </div>
  );
}

function shortResult(c: SavedCheck): string {
  const r = c.result;
  if (c.kind === "day") return tr("Sun {0}° high, {1}", r.elevation?.toFixed(1), direction(r.azimuth ?? 0));
  if (c.kind === "places") return r.width_km ? tr("Band {0} km wide", r.width_km.toLocaleString("en-US")) : tr("Area on the map");
  if (r.times) return r.times.length ? tr("{0} on {1}", r.times.map((t) => clock(t.best)).join(tr(" or ")), c.inputs.date) : tr("No time fits on {0}", c.inputs.date);
  return tr("{0} days possible", r.possible ?? 0);
}

function When({ v, set, zones }: { v: Inputs; set: (v: Partial<Inputs>) => void; zones: string[] | undefined }) {
  const [tz, setTz] = useState(v.tz);
  useEffect(() => setTz(v.tz), [v.tz]);
  const good = !zones || zones.includes(tz);
  // the last day may still be from another question
  const length = (Date.parse(v.dateTo) - Date.parse(v.date)) / 86_400_000;
  const oneYear = length > 0 && length < 366;
  const year = (n: string) => ({ date: `${n}-01-01`, dateTo: `${n}-12-31` });
  return (
    <div className="space-y-3">
      <div className="flex items-end gap-3">
        <label className="min-w-0 flex-1"><span className="label">{v.question === "times" && v.range ? tr("First day") : tr("Date")}</span><input type="date" className="input" min="1900-01-01" max="2100-12-31" value={v.date} onChange={(e) => set({ date: e.target.value })} /></label>
        {v.question === "times" ? v.range && <label className="min-w-0 flex-1"><span className="label">{tr("Last day")}</span><input type="date" className="input" min="1900-01-01" max="2100-12-31" value={v.dateTo} onChange={(e) => set({ dateTo: e.target.value })} /></label>
          : <label className="w-32"><span className="label">{tr("Time")}</span><input type="time" className="input" value={v.time} onChange={(e) => set({ time: e.target.value })} /></label>}
      </div>
      {v.question === "times" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          <label className="flex items-center gap-2"><input type="checkbox" checked={v.range} onChange={(e) => set({ range: e.target.checked, ...(e.target.checked && !oneYear ? year(v.date.slice(0, 4)) : {}) })} />{tr(" The day is not known")}</label>
          {v.range && /^\d{4}/.test(v.date) && <button className="btn btn-sm" onClick={() => set(year(v.date.slice(0, 4)))}>{tx("All of {0}", v.date.slice(0, 4))}</button>}
        </div>
      )}
      <div>
        <Field label={tr("Timezone there")}><input className={`input ${good ? "" : "border-danger"}`} list="sun-zones" value={tz} onChange={(e) => { setTz(e.target.value); if (!zones || zones.includes(e.target.value)) set({ tz: e.target.value, tzFrom: "" }); }} onBlur={() => !good && setTz(v.tz)} /></Field>
        <datalist id="sun-zones">{zones?.map((z) => <option key={z} value={z} />)}</datalist>
        {(v.tzFrom || !good) && <p className="mt-1 text-xs text-muted">{good ? v.tzFrom : tr("Pick a timezone from the list.")}</p>}
      </div>
    </div>
  );
}

interface ShadowProps {
  v: Inputs;
  set: (v: Partial<Inputs>) => void;
  measured: Measured | null;
  error: unknown;
  info: PhotoInfo | undefined;
  drawing: boolean;
  onDraw: () => void;
  onChoose: () => void;
  onMark: () => void;
  onPlace: (lat: number, lon: number) => void;
}

function ShadowInputs({ v, set, measured, error, info, drawing, onDraw, onChoose, onMark, onPlace }: ShadowProps) {
  const box = (k: "object" | "shadow" | "errorPct" | "height" | "heightError" | "direction" | "directionError", label: string, placeholder = "") => (
    <Field label={label}><input className={`input tabular-nums ${v[k].trim() && num(v[k]) === null ? "border-danger" : ""}`} inputMode="decimal" value={v[k]} placeholder={placeholder} onChange={(e) => set({ [k]: e.target.value })} /></Field>
  );
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex items-center gap-1" role="radiogroup" aria-label={tr("How the shadow is measured")}>
        <h2 className="flex-1 text-[15px] font-semibold">{tr("The shadow")}</h2>
        {HOWS.map(([k, l]) => <button key={k} role="radio" aria-checked={v.how === k} className={`btn btn-sm ${v.how === k ? "border-accent text-accent" : ""}`} onClick={() => set({ how: k })}>{l}</button>)}
      </div>
      {v.how === "photo" ? (
        !v.photo ? <button className="btn w-full" onClick={onChoose}><Camera className="h-4 w-4" />{tr(" Choose the photo")}</button> : (
          <div className="space-y-2">
            <p className="truncate text-[13px]" title={v.photo.name}>{v.photo.name || tr("Photo")}{v.photo.frame !== null && tr(", frame {0}", v.photo.frame + 1)}</p>
            {measured?.sun_height !== undefined && <p className="text-[13px] text-muted tabular-nums">{tx("Sun {0}° high, between {1}° and {2}°", measured.sun_height.toFixed(1), measured.low?.toFixed(1), measured.high?.toFixed(1))}</p>}
            {error != null && <p className="text-[13px] text-danger" role="alert">{errorMessage(error)}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-sm" onClick={onMark}><Pencil className="h-3.5 w-3.5" />{tr(" Mark the shadow")}</button>
              <button className="btn btn-sm" onClick={onChoose}>{tr("Another photo")}</button>
              {info?.lat != null && info.lon !== null && <button className="btn btn-sm" onClick={() => onPlace(info.lat!, info.lon!)}>{tr("Use the place in the file")}</button>}
              {info?.taken && v.question === "places" && <button className="btn btn-sm" onClick={() => { const t = formatTime(info.taken, v.tz); set({ date: t.slice(0, 10), time: t.slice(11, 16) }); }}>{tr("Use the time in the file")}</button>}
              {info?.taken && v.question === "times" && <button className="btn btn-sm" onClick={() => set({ date: dayOf(info.taken!, v.tz), range: false })}>{tr("Use the day in the file")}</button>}
            </div>
          </div>
        )
      ) : (
        <>
          {v.how === "lengths" ? <><div className="grid grid-cols-3 gap-3">{box("object", tr("Object height"))}{box("shadow", tr("Shadow length"))}{box("errorPct", tr("Off by (%)"))}</div><p className="text-xs text-muted">{tr("Any unit, as long as both use the same one. Heights in a photo can be compared too, if the shadow falls straight to the side.")}</p></>
            : <div className="grid grid-cols-2 gap-3">{box("height", tr("Sun height (°)"))}{box("heightError", tr("Off by (°)"))}</div>}
          <div className="grid grid-cols-2 gap-3">{box("direction", tr("Shadow points to (°)"), tr("Not known"))}{box("directionError", tr("Off by (°)"))}</div>
          <button className={`btn btn-sm ${drawing ? "border-accent text-accent" : ""}`} aria-pressed={drawing} onClick={onDraw}><Pencil className="h-3.5 w-3.5" /> {drawing ? tr("Stop drawing") : v.how === "lengths" ? tr("Draw the shadow on the satellite map") : tr("Draw its direction on the satellite map")}</button>
          {drawing && v.how === "lengths" && <p className="text-xs text-muted">{tr("This gives its direction and its length in metres. The height of the object must then be in metres too.")}</p>}
        </>
      )}
    </div>
  );
}
