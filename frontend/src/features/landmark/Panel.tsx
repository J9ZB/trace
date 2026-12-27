import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Copy, Crosshair, ImagePlus, Loader2, Mountain, Network, Sun, Trash2 } from "lucide-react";
import { Field } from "@/components/ui";
import { PinButton } from "@/features/pinned/PinButton";
import { post } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { compass, formatArea, formatDecimal, formatDms, formatLength } from "@/lib/geo";
import { OWN_WINDOW } from "@/lib/ownWindow";
import { toast } from "@/lib/stores";
import { errorMessage } from "@/lib/format";
import { COLOURS, ICONS, KIND_NAME, photoUrl, pinTitle, shapeTitle, type Pin, type Project, type Sel, type Shape } from "./types";
import { howText } from "./how";
import { tr, tx } from "@/lib/i18n";

export const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(tr("Copied"), text);
  } catch (e) {
    toast.error(tr("Could not copy"), errorMessage(e));
  }
};

/** Two presses, so one slip does not delete. */
export function DeleteButton({ what, onDelete }: { what: string; onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  return (
    <button className={`btn btn-sm ${sure ? "btn-danger" : ""}`} onClick={() => (sure ? onDelete() : setSure(true))} onBlur={() => setSure(false)}>
      <Trash2 className="h-3.5 w-3.5" /> {sure ? tr("Press again to delete the {0}", what) : tr("Delete")}
    </button>
  );
}

function Swatches({ value, onPick }: { value: string; onPick: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {COLOURS.map((c) => <button key={c} type="button" aria-label={tr("Colour {0}", c)} aria-pressed={c === value} onClick={() => onPick(c)} className={`h-7 w-7 rounded-full border-2 ${c === value ? "border-fg ring-2 ring-accent" : "border-well"}`} style={{ background: c }} />)}
    </div>
  );
}

/** A field that is saved when it is left, or with Enter. */
function Text({ value, onSave, area, ...rest }: { value: string; onSave: (v: string) => void; area?: boolean; placeholder?: string; "aria-label": string }) {
  const [v, setV] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setV(value);
  }
  const save = () => v.trim() !== value && onSave(v.trim());
  return area ? (
    <textarea {...rest} dir="auto" className="input min-h-20 w-full" maxLength={4000} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} />
  ) : (
    <input {...rest} dir="auto" className="input w-full" maxLength={200} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
}

const PLACES: [string, (lat: string, lon: string) => string][] = [
  [tr("Google Maps"), (a, o) => `https://www.google.com/maps/search/?api=1&query=${a},${o}`],
  [tr("Street View"), (a, o) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${a},${o}`],
  [tr("Google Earth"), (a, o) => `https://earth.google.com/web/search/${a},${o}`],
  [tr("Older satellite pictures"), (a, o) => `https://livingatlas.arcgis.com/wayback/#mapCenter=${o}%2C${a}%2C17&mode=explore`],
  [tr("Bing aerial"), (a, o) => `https://www.bing.com/maps?cp=${a}~${o}&lvl=17&style=h`],
  [tr("Yandex"), (a, o) => `https://yandex.com/maps/?ll=${o},${a}&z=17&l=sat`],
  [tr("Mapillary"), (a, o) => `https://www.mapillary.com/app/?lat=${a}&lng=${o}&z=17`],
  [tr("OpenStreetMap"), (a, o) => `https://www.openstreetmap.org/?mlat=${a}&mlon=${o}#map=17/${a}/${o}`],
  [tr("Wikimapia"), (a, o) => `https://wikimapia.org/#lat=${a}&lon=${o}&z=17`],
];

function OpenElsewhere({ lat, lon }: { lat: number; lon: number }) {
  const [inside, setInside] = useState(() => localStorage.getItem("trace.landmark.inside") === "1");
  const open = async (url: string) => {
    try {
      await post("/api/browser/open", { urls: [url], tab: null });
      toast.info(tr("Opened in Trace's browser"), tr("You can highlight text and save the page there."));
    } catch (e) {
      toast.error(tr("Could not open the page"), errorMessage(e));
    }
  };
  return (
    <div>
      <Link className="btn btn-sm mb-3" to={`/sun?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`} {...(OWN_WINDOW ? { target: "_blank" } : {})}><Sun className="h-3.5 w-3.5" />{tr(" Sun and shadows here")}</Link>
      <span className="label">{tr("Look at this place on")}</span>
      <div className="flex flex-wrap gap-1.5">
        {PLACES.map(([name, url]) => {
          const u = url(lat.toFixed(6), lon.toFixed(6));
          return inside ? <button key={name} className="btn btn-sm" onClick={() => void open(u)}>{name}</button> : <a key={name} className="btn btn-sm" href={u} target="_blank" rel="noreferrer">{name}</a>;
        })}
      </div>
      <label className="mt-2 flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={inside} onChange={(e) => { setInside(e.target.checked); localStorage.setItem("trace.landmark.inside", e.target.checked ? "1" : "0"); }} />{tr(" Open in Trace's browser, where you can save the page")}
      </label>
    </div>
  );
}

interface PinProps {
  pin: Pin;
  busy: string;
  onPatch: (v: Record<string, unknown>) => void;
  onPlace: (text: string) => void;
  onPhoto: () => void;
  onDelete: () => void;
  onBoard: () => void;
  onTerrain: () => void;
  onEvidence: (id: number) => void;
  onCentre: () => void;
}

export function PinDetail({ pin, busy, onPatch, onPlace, onPhoto, onDelete, onBoard, onTerrain, onEvidence, onCentre }: PinProps) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-4 p-4" data-testid="pin-detail">
      <Field label={tr("Name")}><Text aria-label={tr("Name")} value={pin.label} placeholder={tr("Pin {0}", pin.id)} onSave={(label) => onPatch({ label })} /></Field>
      <div>
        <span className="label">{tr("Place")}</span>
        {editing ? (
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); onPlace(String(new FormData(e.currentTarget).get("at"))); setEditing(false); }}>
            <input name="at" className="input min-w-0 flex-1" autoFocus defaultValue={formatDecimal(pin.lat, pin.lon)} aria-label={tr("Coordinates, map address or plus code")} />
            <button className="btn btn-sm btn-primary">{tr("Move")}</button>
          </form>
        ) : (
          <button className="block w-full rounded px-0.5 text-start tabular-nums hover:bg-raised" onClick={() => setEditing(true)} title={tr("Change the coordinates")} data-testid="pin-place">
            <span className="block text-[15px] font-semibold">{formatDecimal(pin.lat, pin.lon)}</span>
            <span className="block text-xs text-muted">{formatDms(pin.lat, pin.lon)}</span>
          </button>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button className="btn btn-sm" onClick={() => void copyText(formatDecimal(pin.lat, pin.lon))}><Copy className="h-3.5 w-3.5" />{tr(" Copy")}</button>
          <button className="btn btn-sm" onClick={() => void copyText(formatDms(pin.lat, pin.lon))}>{tr("Copy as degrees")}</button>
          <button className="btn btn-sm" onClick={onCentre}><Crosshair className="h-3.5 w-3.5" />{tr(" Centre")}</button>
        </div>
        {pin.how && <p className="mt-2 text-xs text-muted">{howText(pin.how)}</p>}
      </div>
      <Field label={tr("Note")}><Text aria-label={tr("Note")} area value={pin.note} placeholder={tr("Notes about this place")} onSave={(note) => onPatch({ note })} /></Field>
      <div>
        <span className="label">{tr("Photo")}</span>
        {pin.evidence_id !== null ? (
          <div className="flex gap-3">
            <button onClick={() => onEvidence(pin.evidence_id!)} title={tr("Open the evidence details")}><img src={caseUrl(photoUrl(pin, 320))} alt="" className="h-24 w-32 rounded bg-well object-cover" /></button>
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
              <span className="w-full truncate text-xs text-muted" title={pin.evidence_name ?? ""}>{pin.evidence_name}{pin.frame !== null ? tr(", frame {0}", pin.frame + 1) : ""}</span>
              <button className="btn btn-sm" onClick={onPhoto}>{tr("Change or cut out")}</button>
              <button className="btn btn-sm" onClick={() => onPatch({ evidence_id: null })}>{tr("Remove")}</button>
            </div>
          </div>
        ) : <button className="btn btn-sm" onClick={onPhoto}><ImagePlus className="h-3.5 w-3.5" />{tr(" Add a photo")}</button>}
      </div>
      <div><span className="label">{tr("Colour")}</span><Swatches value={pin.colour} onPick={(colour) => onPatch({ colour })} /></div>
      <div>
        <span className="label">{tr("Symbol")}</span>
        <div className="flex flex-wrap gap-1">
          {Object.entries(ICONS).map(([k, { icon: Icon, label }]) => <button key={k} className={`grid h-8 w-8 place-items-center rounded border ${pin.icon === k ? "border-accent text-accent" : "border-line text-muted hover:border-line-strong hover:text-fg"}`} aria-label={label} title={label} aria-pressed={pin.icon === k} onClick={() => onPatch({ icon: k })}><Icon className="h-4 w-4" /></button>)}
        </div>
      </div>
      <OpenElsewhere lat={pin.lat} lon={pin.lon} />
      <div className="flex flex-wrap gap-1.5 border-t border-line pt-4">
        <PinButton kind="place" id={pin.id} />
        <button className="btn btn-sm" disabled={busy === "board"} onClick={onBoard} data-testid="pin-to-board">{busy === "board" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Network className="h-3.5 w-3.5" />}{tr(" Send to board")}</button>
        <button className="btn btn-sm" onClick={onTerrain} title={tr("Show the skyline from here")}><Mountain className="h-3.5 w-3.5" />{tr(" Use in Terrain")}</button>
        <DeleteButton what={tr("pin")} onDelete={onDelete} />
      </div>
      <p className="text-xs text-faint">{tr("Drag the pin on the map to move it.")}</p>
    </div>
  );
}

/** How long the way took. Three boxes, so 1:30 cannot be read in two ways. */
function TimeTaken({ value, onSave }: { value: number | null; onSave: (seconds: number | null) => void }) {
  const split = (s: number | null) => (s === null ? ["", "", ""] : [String(Math.floor(s / 3600)), String(Math.floor((s % 3600) / 60)), String(Math.round((s % 60) * 100) / 100)]);
  const [v, setV] = useState(() => split(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setV(split(value));
  }
  const save = () => {
    const n = v.map((t) => Number(t.replace(",", ".")) || 0);
    const total = n[0] * 3600 + n[1] * 60 + n[2];
    const next = total > 0 ? total : null;
    if (next !== value) onSave(next);
  };
  return (
    <div role="group" aria-label={tr("Travel time")} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && save()} onKeyDown={(e) => e.key === "Enter" && save()}>
      <span className="label">{tr("Travel time")}</span>
      <div className="flex items-center gap-1.5 text-[13px] text-muted">
        {["h", "min", "s"].map((u, i) => <label key={u} className="flex items-center gap-1.5"><input className="input w-16 text-end tabular-nums" inputMode="decimal" value={v[i]} placeholder="0" aria-label={{ h: tr("Hours"), min: tr("Minutes"), s: tr("Seconds") }[u]} onChange={(e) => setV((o) => o.map((x, k) => (k === i ? e.target.value : x)))} /> {u}</label>)}
      </div>
    </div>
  );
}

export function ShapeDetail({ shape, pins, onPatch, onDelete, onCentre }: { shape: Shape; pins: Pin[]; onPatch: (v: Record<string, unknown>) => void; onDelete: () => void; onCentre: () => void }) {
  const { segments, total_m, area_m2, warning, method, speed } = shape.measure;
  const big = area_m2 !== undefined ? formatArea(area_m2) : formatLength(total_m);
  return (
    <div className="space-y-4 p-4" data-testid="shape-detail">
      <div>
        <div className="title text-[34px] tabular-nums">{big}</div>
        {area_m2 !== undefined && <p className="mt-1 text-sm text-muted">{tx("Outline {0}", formatLength(total_m))}</p>}
        {shape.kind === "link" && <p className="mt-1 text-sm text-muted">{shapeTitle({ ...shape, label: "" }, pins)}</p>}
      </div>
      {warning && <p className="text-xs text-warn">{warning}</p>}
      <Field label={tr("Name")}><Text aria-label={tr("Name")} value={shape.label} placeholder={shapeTitle(shape, pins)} onSave={(label) => onPatch({ label })} /></Field>
      {shape.kind !== "area" && (
        <div>
          <TimeTaken value={shape.duration_s} onSave={(duration_s) => onPatch({ duration_s })} />
          {speed && (
            <div className="mt-3" data-testid="speed">
              <div className="title text-[30px] tabular-nums">{tx("{0} km/h", speed.km_h.toLocaleString("en-US", { maximumFractionDigits: 1 }))}</div>
              <p className="mt-1 text-[13px] text-muted tabular-nums">{tx("{0} mph, {1} knots, {2} m/s. Average speed along your line. If the real route had more bends, it was faster.", speed.mph.toFixed(1), speed.knots.toFixed(1), speed.m_s.toFixed(1))}</p>
            </div>
          )}
        </div>
      )}
      <div><span className="label">{tr("Colour")}</span><Swatches value={shape.colour} onPick={(colour) => onPatch({ colour })} /></div>
      <div className="max-h-72 overflow-y-auto">
        <table className="w-full text-[13px] tabular-nums">
          <thead className="text-start text-xs text-muted"><tr><th className="py-1 font-medium">{tr("Part")}</th><th className="py-1 text-end font-medium">{tr("Length")}</th><th className="py-1 text-end font-medium">{tr("Direction")}</th></tr></thead>
          <tbody>{segments.map((s, i) => <tr key={i} className="border-t border-line"><td className="py-1.5">{i + 1}</td><td className="py-1.5 text-end">{formatLength(s.m)}</td><td className="py-1.5 text-end">{s.bearing_deg === null ? "" : `${s.bearing_deg.toFixed(1)}° ${compass(s.bearing_deg)}`}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="text-xs text-muted">{method}</p>
      <div className="flex flex-wrap gap-1.5 border-t border-line pt-4">
        <button className="btn btn-sm" onClick={onCentre}><Crosshair className="h-3.5 w-3.5" />{tr(" Show all of it")}</button>
        <button className="btn btn-sm" onClick={() => void copyText(big)}><Copy className="h-3.5 w-3.5" />{tr(" Copy")}</button>
        <DeleteButton what={KIND_NAME[shape.kind].toLowerCase()} onDelete={onDelete} />
      </div>
    </div>
  );
}

export function Lists({ project, onPick, extra }: { project: Project | undefined; onPick: (s: Sel) => void; extra?: ReactNode }) {
  const [tab, setTab] = useState<"pins" | "shapes">("pins");
  const [q, setQ] = useState("");
  const pins = project?.pins ?? [];
  const shapes = project?.shapes ?? [];
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  const row = "flex w-full items-center gap-3 rounded-md px-2 py-2 text-start hover:bg-raised";
  return (
    <div className="p-3">
      <div className="mb-3 flex gap-1" role="tablist">
        {([["pins", tr("Pins ({0})", pins.length)], ["shapes", tr("Measures ({0})", shapes.length)]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`btn btn-sm flex-1 ${tab === k ? "border-accent text-accent" : ""}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === "pins" && (
        <>
          {pins.length > 8 && <input className="input mb-2 w-full" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Find a pin")} aria-label={tr("Find a pin")} />}
          {!pins.length && <p className="px-2 py-3 text-[13px] leading-relaxed text-muted">{tr("No pins yet. Press P and click the map, or paste coordinates or a map address into the search box.")}</p>}
          <ul data-testid="pin-list">
            {pins.filter((p) => match(`${pinTitle(p)} ${p.note}`)).map((p) => {
              const Icon = (ICONS[p.icon] ?? ICONS.pin).icon;
              return (
                <li key={p.id}>
                  <button className={row} onClick={() => onPick({ type: "pin", id: p.id })}>
                    {p.evidence_id !== null ? <PinThumb pin={p} /> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#141414]" style={{ background: p.colour }}><Icon className="h-5 w-5" /></span>}
                    <span className="min-w-0"><span className="block truncate text-[13.5px] font-medium">{pinTitle(p)}</span><span className="block truncate text-xs text-muted tabular-nums">{p.note || formatDecimal(p.lat, p.lon)}</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
          {extra}
        </>
      )}
      {tab === "shapes" && (
        <>
          {!shapes.length && <p className="px-2 py-3 text-[13px] leading-relaxed text-muted">{tr("Nothing measured yet. Press M for a distance, A for an area, or L to link two pins.")}</p>}
          <ul data-testid="shape-list">
            {shapes.map((s) => (
              <li key={s.id}>
                <button className={row} onClick={() => onPick({ type: "shape", id: s.id })}>
                  <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: s.colour }} />
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">{shapeTitle(s, pins)}</span>
                  <span className="shrink-0 text-[13px] font-semibold tabular-nums">{s.measure.area_m2 !== undefined ? formatArea(s.measure.area_m2) : formatLength(s.measure.total_m)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const PinThumb = ({ pin }: { pin: Pin }) => <span className="h-10 w-10 shrink-0 overflow-hidden rounded border-2" style={{ borderColor: pin.colour }}><img src={caseUrl(photoUrl(pin, 160))} alt="" className="h-full w-full object-cover" /></span>;

export function BackHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return <button className="flex w-full items-center gap-2 border-b border-line px-4 py-3 text-start text-sm font-semibold hover:bg-raised" onClick={onBack} aria-label={tr("Back to the list")}><ArrowLeft className="h-4 w-4 shrink-0" /><span className="truncate">{title}</span></button>;
}

