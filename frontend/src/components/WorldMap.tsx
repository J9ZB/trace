import { useEffect, useRef, useState, type ReactNode } from "react";
import { geoBounds, geoNaturalEarth1, geoPath } from "d3-geo";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import { feature } from "topojson-client";
import { Minus, Plus } from "lucide-react";
import { tr } from "@/lib/i18n";

const W = 960;
const H = 500;
const CLOSEST = 24;
type Land = Feature<Geometry, { name: string }>;
export interface Shape {
  key: string;
  /** the country's number in ISO 3166; a few disputed areas have none */
  id: string | undefined;
  name: string;
  d: string;
  at: [number, number];
  /** width or height on the whole map, the larger one */
  size: number;
  /** west, south, east, north; east is smaller than west for a country across the date line */
  bounds: [number, number, number, number];
}
interface Win { x: number; y: number; k: number }

let shapes: Promise<Shape[]> | null = null;
/** The outlines are a separate file that is only read when somebody opens a map. */
export function loadWorld(): Promise<Shape[]> {
  shapes ??= read().catch((e) => {
    shapes = null;
    throw e;
  });
  return shapes;
}
async function read(): Promise<Shape[]> {
  const topo = (await import("world-atlas/countries-50m.json")).default as unknown as Parameters<typeof feature>[0];
  const land = feature(topo, topo.objects.countries) as unknown as FeatureCollection<Geometry, { name: string }>;
  const path = geoPath(geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" })).digits(2);
  return (land.features as Land[]).map((f, i) => {
    const [[w, s], [e, n]] = geoBounds(f);
    const [[x0, y0], [x1, y1]] = path.bounds(f);
    return { size: Math.max(x1 - x0, y1 - y0), key: `${f.id ?? "x"}-${i}`, id: f.id as string | undefined, name: f.properties.name, d: path(f) ?? "", at: path.centroid(f), bounds: [w, s, e, n] };
  });
}

const hold = (w: Win): Win => {
  const k = Math.min(CLOSEST, Math.max(1, w.k));
  return { k, x: Math.min(W - W / k, Math.max(0, w.x)), y: Math.min(H - H / k, Math.max(0, w.y)) };
};

interface Props {
  shapes: Shape[];
  look: (s: Shape) => { fill: string; opacity?: number };
  /** drawn with a bright edge */
  marked: string | null;
  /** the map moves here when it changes */
  goTo?: Shape | null;
  label: string;
  testid: string;
  onOver: (s: Shape | null) => void;
  onPick?: (s: Shape | null) => void;
  /** patterns for the fills; they get the zoom so that their lines keep their width */
  defs?: (k: number) => ReactNode;
  /** gets a ring while it is too small to be seen */
  ring?: (s: Shape) => boolean;
  /** fills the box it is in instead of setting its own height */
  fill?: boolean;
}

/** The countries of the world: drag to move, turn the wheel to zoom. */
export function WorldMap({ shapes, look, marked, goTo, label, testid, onOver, onPick, defs, ring, fill }: Props) {
  const [win, setWin] = useState<Win>({ x: 0, y: 0, k: 1 });
  const svg = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ x: number; y: number; w: Win; moved: boolean } | null>(null);
  const zoom = (f: number, at?: DOMPoint) =>
    setWin((w) => {
      const k = Math.min(CLOSEST, Math.max(1, w.k * f));
      const [px, py] = at ? [at.x, at.y] : [w.x + W / w.k / 2, w.y + H / w.k / 2];
      return hold({ k, x: px - ((px - w.x) * w.k) / k, y: py - ((py - w.y) * w.k) / k });
    });
  const wheel = useRef(zoom);
  wheel.current = zoom;
  useEffect(() => {
    const el = svg.current!;
    const on = (e: WheelEvent) => {
      e.preventDefault();
      const m = el.getScreenCTM();
      wheel.current(Math.exp(-e.deltaY * 0.002), m ? new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()) : undefined);
    };
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);
  useEffect(() => {
    if (goTo) setWin(hold({ k: 5, x: goTo.at[0] - W / 10, y: goTo.at[1] - H / 10 }));
  }, [goTo]);
  const under = (t: EventTarget) => shapes.find((s) => s.key === (t as Element).getAttribute("data-key")) ?? null;

  const path = (s: Shape, on: boolean) => {
    const { fill: colour, opacity = 1 } = look(s);
    return <path key={on ? `on-${s.key}` : s.key} data-key={s.key} d={s.d} fill={colour} opacity={opacity} stroke={on ? "#f3ece4" : "#141414"} strokeWidth={(on ? 2 : 0.6) / win.k} style={on ? { paintOrder: "stroke" } : undefined} />;
  };
  const chosen = shapes.find((s) => s.key === marked);
  return (
    <div className={fill ? "relative h-full" : "relative"}>
      <svg direction="ltr"
        ref={svg}
        viewBox={`${win.x} ${win.y} ${W / win.k} ${H / win.k}`}
        className={`block w-full cursor-grab touch-none active:cursor-grabbing ${fill ? "h-full" : ""}`}
        style={fill ? undefined : { aspectRatio: `${W} / ${H}` }}
        role="img"
        aria-label={label}
        data-testid={testid}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, w: win, moved: false }; }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return onOver(under(e.target));
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
          const per = 1 / (e.currentTarget.getScreenCTM()?.a || 1);
          if (d.moved) setWin(hold({ k: d.w.k, x: d.w.x - (e.clientX - d.x) * per, y: d.w.y - (e.clientY - d.y) * per }));
        }}
        onPointerUp={(e) => {
          // the svg holds the pointer, so the country under it has to be looked up
          if (drag.current && !drag.current.moved) onPick?.(under(document.elementFromPoint(e.clientX, e.clientY) ?? e.target));
          drag.current = null;
        }}
        onPointerCancel={() => void (drag.current = null)}
        onPointerLeave={() => onOver(null)}
      >
        {defs && <defs>{defs(win.k)}</defs>}
        {shapes.map((s) => path(s, false))}
        {ring && shapes.filter((s) => s.size * win.k < 12 && ring(s)).map((s) => <circle key={`ring-${s.key}`} data-key={s.key} cx={s.at[0]} cy={s.at[1]} r={9 / win.k} fill="transparent" stroke="#ff5a5f" strokeWidth={2 / win.k} />)}
        {chosen && <g pointerEvents="none">{path(chosen, true)}</g>}
      </svg>
      <div className="absolute end-3 bottom-3 flex flex-col gap-1">
        <button className="btn btn-sm px-1.5" onClick={() => zoom(1.8)} aria-label={tr("Zoom in")}><Plus className="h-4 w-4" /></button>
        <button className="btn btn-sm px-1.5" onClick={() => zoom(1 / 1.8)} aria-label={tr("Zoom out")}><Minus className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
