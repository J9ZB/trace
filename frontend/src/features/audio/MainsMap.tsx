import { useEffect, useMemo, useRef, useState } from "react";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import { feature } from "topojson-client";
import { Minus, Plus } from "lucide-react";
import { ErrorState, Loading } from "@/components/ui";
import { Modal } from "@/components/Modal";
import { fits, mainsOf, mainsText } from "./mains";

const W = 960;
const H = 500;
type Land = Feature<Geometry, { name: string }>;
interface Shape {
  key: string;
  id: string | undefined;
  name: string;
  d: string;
  at: [number, number];
}
interface Win {
  x: number;
  y: number;
  k: number;
}
const FILL = { 50: "#b8a59f", 60: "#d7192a", both: "url(#mains-both)" };

/** The map is a separate file that is only read when somebody opens it. */
async function load(): Promise<Shape[]> {
  const topo = (await import("world-atlas/countries-50m.json")).default as unknown as Parameters<typeof feature>[0];
  const land = feature(topo, topo.objects.countries) as unknown as FeatureCollection<Geometry, { name: string }>;
  const path = geoPath(geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" })).digits(2);
  return (land.features as Land[]).map((f, i) => ({ key: `${f.id ?? "x"}-${i}`, id: f.id as string | undefined, name: f.properties.name, d: path(f) ?? "", at: path.centroid(f) }));
}

const hold = (w: Win): Win => {
  const k = Math.min(24, Math.max(1, w.k));
  return { k, x: Math.min(W - W / k, Math.max(0, w.x)), y: Math.min(H - H / k, Math.max(0, w.y)) };
};

/** The countries a mains hum can come from. `hz` dims the ones that do not fit. */
export function MainsMap({ hz: start, onClose }: { hz: 50 | 60 | null; onClose: () => void }) {
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [hz, setHz] = useState(start);
  const [over, setOver] = useState<Shape | null>(null);
  const [picked, setPicked] = useState<Shape | null>(null);
  const [win, setWin] = useState<Win>({ x: 0, y: 0, k: 1 });
  const svg = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; y: number; w: Win } | null>(null);
  useEffect(() => {
    load().then(setShapes, setError);
  }, []);
  const names = useMemo(() => (shapes ?? []).filter((s) => mainsOf(s.id) !== null).sort((a, b) => a.name.localeCompare(b.name)), [shapes]);
  const zoom = (f: number, cx = 0.5, cy = 0.5) =>
    setWin((w) => {
      const k = Math.min(24, Math.max(1, w.k * f));
      return hold({ k, x: w.x + (cx * W) / w.k - (cx * W) / k, y: w.y + (cy * H) / w.k - (cy * H) / k });
    });
  const wheel = useRef(zoom);
  wheel.current = zoom;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      wheel.current(Math.exp(-e.deltaY * 0.002), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    };
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, [shapes]);

  const goTo = (key: string) => {
    const s = names.find((n) => n.key === key) ?? null;
    setPicked(s);
    if (s) setWin(hold({ k: 5, x: s.at[0] - W / 10, y: s.at[1] - H / 10 }));
  };
  const shown = over ?? picked;
  const choice = (v: 50 | 60 | null, label: string) => (
    <button className={`btn btn-sm ${hz === v ? "border-accent text-accent" : ""}`} aria-pressed={hz === v} onClick={() => setHz(v)}>{label}</button>
  );
  return (
    <Modal title="Where mains power hums at 50 or 60 Hz" onClose={onClose} width={1080}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {choice(null, "All")}
        {choice(50, "Only 50 Hz")}
        {choice(60, "Only 60 Hz")}
        <select className="input ml-auto w-56" aria-label="Go to a country" value={picked?.key ?? ""} onChange={(e) => goTo(e.target.value)}>
          <option value="">Go to a country</option>
          {names.map((n) => <option key={n.key} value={n.key}>{n.name}</option>)}
        </select>
      </div>
      {error ? <ErrorState error={error} /> : !shapes ? <Loading label="Drawing the map" /> : (
        <div className="relative overflow-hidden rounded-md border border-line bg-well">
          <svg
            ref={svg}
            viewBox={`${win.x} ${win.y} ${W / win.k} ${H / win.k}`}
            className="block w-full cursor-grab touch-none active:cursor-grabbing"
            style={{ aspectRatio: `${W} / ${H}` }}
            role="img"
            aria-label="World map of mains frequency"
            data-testid="mains-map"
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, w: win }; }}
            onPointerMove={(e) => {
              const el = e.currentTarget;
              const d = drag.current;
              if (!d) return setOver(shapes.find((s) => s.key === (e.target as Element).getAttribute("data-key")) ?? null);
              const per = W / d.w.k / el.getBoundingClientRect().width;
              setWin(hold({ k: d.w.k, x: d.w.x - (e.clientX - d.x) * per, y: d.w.y - (e.clientY - d.y) * per }));
            }}
            onPointerUp={() => void (drag.current = null)}
            onPointerCancel={() => void (drag.current = null)}
            onPointerLeave={() => setOver(null)}
          >
            <defs>
              <pattern id="mains-both" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform={`scale(${1 / win.k}) rotate(45)`}>
                <rect width="6" height="6" fill={FILL[50]} />
                <rect width="3" height="6" fill={FILL[60]} />
              </pattern>
            </defs>
            {shapes.map((s) => {
              const m = mainsOf(s.id);
              const on = shown?.key === s.key;
              return <path key={s.key} data-key={s.key} d={s.d} fill={m === null ? "#2c2122" : FILL[m]} opacity={m !== null && !fits(s.id, hz) ? 0.18 : 1} stroke={on ? "#f3ece4" : "#141414"} strokeWidth={(on ? 2 : 0.6) / win.k} style={on ? { paintOrder: "stroke" } : undefined} />;
            })}
          </svg>
          <div className="absolute right-3 bottom-3 flex flex-col gap-1">
            <button className="btn btn-sm px-1.5" onClick={() => zoom(1.8)} aria-label="Zoom in"><Plus className="h-4 w-4" /></button>
            <button className="btn btn-sm px-1.5" onClick={() => zoom(1 / 1.8)} aria-label="Zoom out"><Minus className="h-4 w-4" /></button>
          </div>
        </div>
      )}
      <div className="mt-3 flex min-h-6 flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
        <Key fill={FILL[50]} label="50 Hz" />
        <Key fill={FILL[60]} label="60 Hz" />
        <Key fill={`repeating-linear-gradient(135deg, ${FILL[60]} 0 3px, ${FILL[50]} 3px 6px)`} label="Both, or sources disagree" />
        <span className="ml-auto" aria-live="polite" data-testid="mains-place">{shown ? <><b>{shown.name}</b>: {mainsText(shown.id)}</> : <span className="text-muted">Point at a country</span>}</span>
      </div>
      <p className="mt-3 max-w-[80ch] text-xs leading-relaxed text-muted">
        An indicator, not a place: the hum tells which kind of grid was near the recorder, and generators, ships or an earlier recording can add another one. In the Caribbean Netherlands, Bonaire has 50 Hz, Saba and Sint Eustatius 60 Hz. From Wikipedia and worldstandards.eu, checked in December 2026. Borders: Natural Earth.
      </p>
    </Modal>
  );
}

function Key({ fill, label }: { fill: string; label: string }) {
  return <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-sm" style={{ background: fill }} />{label}</span>;
}
