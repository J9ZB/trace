import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, Loader2, MapPin, Mountain, Pencil, Plus, Satellite, Trash2 } from "lucide-react";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { EmptyState, ErrorState, Field, Loading, PageHeader, Section, Stat } from "@/components/ui";
import { PinButton } from "@/features/pinned/PinButton";
import { api, get, patch, post, type Job } from "@/lib/api";
import { errorMessage, formatBytes, plural, shortHash } from "@/lib/format";
import { compass, formatDistance, type LonLat } from "@/lib/geo";
import { toast } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import { HorizonChart } from "./HorizonChart";
import { SkylinePanel, hasDraft } from "./SkylinePanel";
import { TerrainMap } from "./TerrainMap";
import { colourOf, titleOf, useViewpoints, type Exported, type Photo, type Skyline, type Viewpoint } from "./types";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

const Terrain3D = lazy(() => import("./Terrain3D"));

interface Form {
  id: number | null;
  name: string;
  lat: string;
  lon: string;
  observer: string;
  range: string;
  sea: boolean;
  source: number | null;
}
const BLANK: Form = { id: null, name: "", lat: "", lon: "", observer: "1.6", range: "25", sea: true, source: null };
const TABS = [["map", tr("Map")], ["3d", "3D"], ["photo", tr("Compare with a photo")]] as const;
type Tab = (typeof TABS)[number][0];

const within = (s: string, lo: number, hi: number) => s.trim() !== "" && Number(s) >= lo && Number(s) <= hi;

export function TerrainPage() {
  const list = useViewpoints();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("map");
  const [chosen, setChosen] = useState<number | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [picking, setPicking] = useState(false);
  const [azimuth, setAzimuth] = useState<number | null>(null);
  const [look, setLook] = useState(0); // the 3D view keeps its direction when the mouse leaves the chart
  const [removing, setRemoving] = useState<Viewpoint | null>(null);
  const [busy, setBusy] = useState("");
  const [job, setJob] = useState<string | null>(null);
  const [photo, setPhoto] = useState<number | null>(null);
  const [frame, setFrame] = useState(0);
  const [files, setFiles] = useState<Exported[]>([]);

  // a pin sent here from the Landmark map opens the form with its place filled in
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const [lat, lon, viewpoint] = [params.get("lat"), params.get("lon"), Number(params.get("viewpoint"))];
    if (viewpoint) {
      setChosen(viewpoint);
      setParams({}, { replace: true });
    }
    if (!lat || !lon) return;
    setForm({ ...BLANK, name: params.get("name") ?? "", lat, lon });
    setParams({}, { replace: true });
  }, [params, setParams]);

  if (list.error) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Loading />;
  const all = list.data;
  const main = all.find((v) => v.id === chosen) ?? all[0];
  const refresh = () => Promise.all([["terrain-viewpoints"], ["terrain-skyline"]].map((queryKey) => qc.invalidateQueries({ queryKey })));

  const guard = async (what: string, failed: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast.error(failed, errorMessage(e));
    }
    setBusy("");
  };
  const calculate = async (ids: number[]) => {
    const j = await post<Job>("/api/terrain/horizon", { ids });
    setJob(j.id);
    try {
      const done = await waitForJob(j.id);
      if (done.status === "failed") throw new Error(done.error ?? tr("The calculation failed"));
      await refresh();
    } finally {
      setJob(null);
    }
  };
  const store = (f: Form) => guard("save", tr("Could not save the viewpoint"), async () => {
    const body = { name: f.name.trim(), lat: Number(f.lat), lon: Number(f.lon), observer_m: Number(f.observer), range_km: Number(f.range), sea_flat: f.sea };
    const v = f.id === null ? await post<Viewpoint>("/api/terrain/viewpoints", { ...body, source_evidence_id: f.source }) : await patch<Viewpoint>(`/api/terrain/viewpoints/${f.id}`, body);
    await refresh();
    setChosen(v.id);
    setForm(null);
    setPicking(false);
    if (!v.horizon) await calculate([v.id]);
  });
  const edit = (v: Viewpoint) => setForm({ id: v.id, name: v.name, lat: String(v.lat), lon: String(v.lon), observer: String(v.observer_m), range: String(v.range_km), sea: v.sea_flat, source: v.source_evidence_id });
  const waiting = all.filter((v) => !v.horizon).map((v) => v.id);
  const hover = (a: number | null) => {
    setAzimuth(a);
    if (a !== null) setLook(a);
  };
  const save = (kind: "csv" | "report") => guard(kind, tr("Could not export"), async () => {
    const ids = all.filter((v) => v.horizon).map((v) => v.id);
    const n = photo === null ? null : await frameOf(photo, frame);
    const sky = kind === "report" && photo !== null ? await get<Skyline>(`/api/terrain/skyline/${photo}${n === null ? "" : `?frame=${n}`}`) : null;
    const ready = !!sky?.result && !sky.stale; // only a finished comparison belongs in the report
    const made = kind === "csv" ? [await post<Exported>("/api/terrain/export/csv", { ids })] : await post<Exported[]>("/api/terrain/export/report", { ids, evidence_id: ready ? photo : null, frame: ready ? n : null });
    setFiles((f) => [...made, ...f]);
    toast.success(tr("{0} saved to the exports folder", plural(made.length, "file")));
    if (sky && !ready) toast.info(tr("The picture is not in the report"), tr("It has no comparison with the viewpoints as they are now. Compare it, then make the report again."));
    else if (sky && photo !== null && hasDraft(photo, n)) toast.info(tr("The report has the last saved skyline"), tr("Your newer changes to the line or camera are not compared yet."));
  });
  const frameOf = async (id: number, n: number) => {
    const p = await qc.fetchQuery({ queryKey: ["terrain-photos"], queryFn: () => get<Photo[]>("/api/terrain/photos") });
    return p.find((x) => x.id === id)?.kind === "video" ? n : null;
  };
  const draft: LonLat | null = form && within(form.lat, -85, 85) && within(form.lon, -180, 180) ? [Number(form.lon), Number(form.lat)] : null;

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={tr("Terrain")}
        subtitle={tr("See the hills and the skyline from any place. Buildings and trees are not included.")}
        actions={
          <>
            <button className="btn" disabled={!!busy || !all.some((v) => v.horizon)} onClick={() => void save("csv")}>{busy === "csv" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}{tr(" CSV")}</button>
            <button className="btn" disabled={!!busy || !all.some((v) => v.horizon)} onClick={() => void save("report")}>{busy === "report" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}{tr(" Report")}</button>
          </>
        }
      />
      <div className="grid flex-1 items-start gap-5 p-6 lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside className="space-y-4">
          <Section title={tr("Viewpoints")} actions={!form && <button className="btn btn-sm" onClick={() => setForm(BLANK)}><Plus className="h-3.5 w-3.5" />{tr(" Add")}</button>}>
            {all.length === 0 && !form && <p className="text-[13px] text-muted">{tr("A viewpoint is a place where the photo may have been taken. Add one to see the skyline from there.")}</p>}
            <ul className="space-y-1" data-testid="viewpoints">
              {all.map((v) => (
                <li key={v.id} className={`flex items-center gap-1 rounded-md border px-1 ${v.id === main?.id ? "border-line-strong bg-raised" : "border-transparent hover:bg-raised"}`}>
                  <button className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-2 text-start" aria-pressed={v.id === main?.id} onClick={() => setChosen(v.id)}>
                    <span className="grid h-6 min-w-6 place-items-center rounded-full px-1 text-[13px] font-bold text-[#141414]" style={{ background: colourOf(v.label) }}>{v.label}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium">{v.name || tr("Viewpoint {0}", v.label)}</span>
                      <span className="block truncate text-xs text-muted tabular-nums">{v.lat.toFixed(5)}, {v.lon.toFixed(5)}</span>
                    </span>
                  </button>
                  <PinButton kind="horizon" id={v.id} small />
                  <Link className="btn btn-ghost btn-sm" aria-label={tr("Show {0} on the map", titleOf(v))} title={tr("Show on the map")} to={`/landmark?${new URLSearchParams({ lat: String(v.lat), lon: String(v.lon), label: titleOf(v), how: `Viewpoint ${v.label} from Terrain` })}`}><Satellite className="h-3.5 w-3.5" /></Link>
                  <button className="btn btn-ghost btn-sm" aria-label={tr("Edit {0}", titleOf(v))} title={tr("Edit")} onClick={() => edit(v)}><Pencil className="h-3.5 w-3.5" /></button>
                  <button className="btn btn-ghost btn-sm" aria-label={tr("Delete {0}", titleOf(v))} title={tr("Delete")} onClick={() => setRemoving(v)}><Trash2 className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
            {waiting.length > 0 && !form && <button className="btn mt-3 w-full" disabled={!!busy} onClick={() => void guard("calc", tr("Could not calculate the horizon"), () => calculate(waiting))}>{busy === "calc" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tx(" Calculate {0}", plural(waiting.length, "horizon"))}</button>}
            {job && <div className="mt-3"><JobProgress jobId={job} /></div>}
          </Section>
          {form && <ViewpointForm form={form} onChange={setForm} busy={busy === "save"} picking={picking} onPick={() => { setTab("map"); setPicking(!picking); }} onSave={() => void store(form)} onCancel={() => { setForm(null); setPicking(false); }} />}
          {files.length > 0 && (
            <Section title={tr("Saved files")}>
              <ul data-testid="terrain-exports">
                {files.map((f) => (
                  <li key={f.name} className="flex items-center gap-2 border-b border-line py-2 last:border-0">
                    <span className="min-w-0 flex-1"><span className="block text-[13px] break-all">{f.name}</span><span className="text-xs text-muted tabular-nums">{formatBytes(f.size)} · <span className="font-mono" title={f.sha256}>{shortHash(f.sha256)}</span></span></span>
                    <a className="btn btn-sm" href={f.url} download={f.name} aria-label={tr("Download {0}", f.name)} title={tr("Download")}><FileDown className="h-3.5 w-3.5" /></a>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </aside>

        <div className="min-w-0 space-y-4">
          <div className="flex gap-1 border-b border-line" role="tablist" aria-label={tr("Terrain views")}>
            {TABS.map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={`-mb-px border-b-2 px-3 py-2 text-[14px] ${tab === k ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:text-fg"}`} onClick={() => { setTab(k); if (k !== "map") setPicking(false); }}>{l}</button>
            ))}
          </div>
          {tab === "map" && <div className="h-[min(56vh,620px)] min-h-80"><TerrainMap viewpoints={all} selected={main?.id ?? null} onSelect={setChosen} draft={draft} picking={picking} azimuth={azimuth} onPick={([lon, lat]) => { setForm((f) => ({ ...(f ?? BLANK), lat: lat.toFixed(6), lon: lon.toFixed(6), source: null })); setPicking(false); }} /></div>}
          {tab === "3d" && (main ? (
            <div className="h-[min(66vh,720px)] min-h-96"><Suspense fallback={<Loading label={tr("Opening the 3D view…")} />}><Terrain3D main={main} viewpoints={all} azimuth={azimuth ?? look} onAzimuth={setLook} /></Suspense></div>
          ) : <EmptyState icon={<Mountain className="h-8 w-8" />} title={tr("No viewpoint yet")} body={tr("Add a viewpoint to see the ground around it in 3D.")} />)}
          {tab === "photo" && <SkylinePanel viewpoints={all} photo={photo} frame={frame} onPhoto={(id) => { setPhoto(id); setFrame(0); }} onFrame={setFrame} azimuth={azimuth} onAzimuth={hover} />}
          {tab !== "photo" && main && (main.horizon ? <Result v={main} others={all.filter((v) => v.id !== main.id)} azimuth={azimuth} onAzimuth={hover} /> : !job && <p className="text-[13px] text-muted">{tx("The horizon of {0} is not calculated yet.", titleOf(main))}</p>)}
        </div>
      </div>
      {removing && (
        <Modal title={tr("Delete viewpoint")} width={440} onClose={() => setRemoving(null)}>
          <p className="text-sm text-muted">{tx("Delete {0} and its calculated horizon? ", titleOf(removing))}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button className="btn" onClick={() => setRemoving(null)}>{tr("Cancel")}</button>
            <button className="btn btn-danger" disabled={!!busy} onClick={() => void guard("delete", tr("Could not delete the viewpoint"), async () => {
              await api(`/api/terrain/viewpoints/${removing.id}`, { method: "DELETE" });
              if (form?.id === removing.id) setForm(null);
              setRemoving(null);
              await refresh();
            })}>{tr("Delete")}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ViewpointForm({ form, onChange, busy, picking, onPick, onSave, onCancel }: { form: Form; onChange: (f: Form) => void; busy: boolean; picking: boolean; onPick: () => void; onSave: () => void; onCancel: () => void }) {
  const photos = useQuery({ queryKey: ["terrain-photos"], queryFn: () => get<Photo[]>("/api/terrain/photos") });
  const placed = (photos.data ?? []).filter((p) => p.lat !== null && p.lon !== null);
  const set = (p: Partial<Form>) => onChange({ ...form, ...p });
  const problem = !within(form.lat, -85, 85) || !within(form.lon, -180, 180) ? tr("Enter a latitude from -85 to 85 and a longitude from -180 to 180.") : !within(form.observer, 0, 10_000) ? tr("The height above ground must be from 0 to 10,000 m.") : !within(form.range, 0.1, 200) ? tr("The range must be from 0.1 to 200 km.") : "";
  /** "45.1, 7.2" pasted into one box fills both */
  const place = (key: "lat" | "lon", text: string) => {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
    set(m ? { lat: m[1], lon: m[2], source: null } : { [key]: text, source: null });
  };
  return (
    <Section title={form.id === null ? tr("New viewpoint") : tr("Edit viewpoint")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSave(); }}>
        <Field label={tr("Name (optional)")}><input className="input" maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <div className="flex gap-2">
          <Field label={tr("Latitude")}><input className="input" inputMode="decimal" value={form.lat} onChange={(e) => place("lat", e.target.value)} /></Field>
          <Field label={tr("Longitude")}><input className="input" inputMode="decimal" value={form.lon} onChange={(e) => place("lon", e.target.value)} /></Field>
        </div>
        <button type="button" className={`btn btn-sm w-full ${picking ? "border-accent/60 text-accent" : ""}`} aria-pressed={picking} onClick={onPick}><MapPin className="h-3.5 w-3.5" /> {picking ? tr("Click the map…") : tr("Pick on the map")}</button>
        {placed.length > 0 && form.id === null && (
          <Field label={tr("Or use the GPS of an item")}>
            <select className="input" value={form.source ?? ""} onChange={(e) => { const p = placed.find((x) => x.id === Number(e.target.value)); if (p) set({ lat: String(p.lat), lon: String(p.lon), source: p.id, name: form.name || p.name.slice(0, 120) }); }}>
              <option value="">{tr("Choose an item…")}</option>
              {placed.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        <div className="flex gap-2">
          <Field label={tr("Eye height (m)")}><input className="input" type="number" min={0} max={10000} step="any" value={form.observer} onChange={(e) => set({ observer: e.target.value })} /></Field>
          <Field label={tr("Range (km)")}><input className="input" type="number" min={0.1} max={200} step="any" value={form.range} onChange={(e) => set({ range: e.target.value })} /></Field>
        </div>
        <label className="flex items-start gap-2 text-[13px] text-muted"><input type="checkbox" className="mt-0.5" checked={form.sea} onChange={(e) => set({ sea: e.target.checked })} />{tr(" Areas below sea level are water (turn off for dry places such as the Dead Sea shore)")}</label>
        {problem && (form.lat || form.lon) && <p className="text-xs text-danger">{problem}</p>}
        <div className="flex gap-2">
          <button type="submit" className="btn btn-primary flex-1" disabled={!!problem || busy}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Save and calculate")}</button>
          <button type="button" className="btn" onClick={onCancel}>{tr("Cancel")}</button>
        </div>
      </form>
    </Section>
  );
}

function Result({ v, others, azimuth, onAzimuth }: { v: Viewpoint; others: Viewpoint[]; azimuth: number | null; onAzimuth: (a: number | null) => void }) {
  const h = v.horizon!;
  const [compare, setCompare] = useState(false);
  const step = Math.round(10 / h.step_deg);
  const rows = Array.from({ length: 36 }, (_, i) => i * step);
  return (
    <>
      <Section title={tr("Horizon from {0}", titleOf(v))} actions={others.some((o) => o.horizon) && <label className="flex items-center gap-1.5 text-[13px] text-muted"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />{tr(" Show the other viewpoints")}</label>}>
        <HorizonChart main={v} others={compare ? others : []} hover={azimuth} onHover={onAzimuth} />
        <p className="mt-3 max-w-3xl text-[13.5px] leading-relaxed text-muted" data-testid="horizon-text">{serverText(v.description ?? "")}</p>
        {h.warnings.map((w) => <p key={w} className="mt-2 text-xs text-warn">{w}</p>)}
        <div className="mt-5 flex flex-wrap gap-x-10 gap-y-4">
          <Stat label={tr("Highest point, toward {0}", h.stats.max_compass)} value={`${h.stats.max_deg.toFixed(1)}°`} />
          <Stat label={tr("Distance to it")} value={formatDistance(h.stats.max_distance_m)} />
          <Stat label={tr("Average angle")} value={`${h.stats.mean_deg.toFixed(1)}°`} />
          <Stat label={tr("Ground height")} value={tr("{0} m", Math.round(h.ground_m))} />
          <Stat label={tr("Terrain")} value={{ flat: tr("Flat"), hilly: tr("Hilly"), mountainous: tr("Mountainous") }[h.stats.terrain]} />
        </div>
      </Section>
      <Section title={tr("Details")}>
        <details>
          <summary className="cursor-pointer text-[13px] text-muted">{tr("Table, every 10 degrees")}</summary>
          <table className="mt-3 w-full max-w-2xl text-[13px] tabular-nums" data-testid="horizon-table">
            <thead><tr className="text-start text-muted"><th className="py-1 font-medium">{tr("Direction")}</th><th className="font-medium">{tr("Angle")}</th><th className="font-medium">{tr("Distance")}</th><th className="font-medium">{tr("Height of that point")}</th></tr></thead>
            <tbody>{rows.map((i) => <tr key={i} className="border-t border-line"><td className="py-1">{i * h.step_deg}° {compass(i * h.step_deg)}</td><td>{h.angle_deg[i].toFixed(2)}°</td><td>{formatDistance(h.distance_m[i])}</td><td>{Math.round(h.height_m[i])} m</td></tr>)}</tbody>
          </table>
        </details>
        <details className="mt-2">
          <summary className="cursor-pointer text-[13px] text-muted">{tr("Data, method and limits")}</summary>
          <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-[13px]">
            <dt className="text-muted">{tr("Source")}</dt><dd>{h.source}</dd>
            <dt className="text-muted">{tr("Tiles used")}</dt><dd>{tx("{0}, zoom {1}", h.tiles, h.zooms.join(", "))}</dd>
            <dt className="text-muted">{tr("Hash of the tiles")}</dt><dd className="font-mono text-xs break-all">{h.tiles_sha256}</dd>
            <dt className="text-muted">{tr("Method")}</dt><dd>{h.method}</dd>
          </dl>
          <ul className="mt-3 list-disc space-y-1 ps-5 text-[13px] text-muted">{h.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
          <p className="mt-3 text-xs text-faint">{h.attribution}</p>
        </details>
      </Section>
    </>
  );
}
