import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fmtHz, fmtTime, freqTicks, freqToUnit, niceTicks, unitToFreq, zoomFreq, zoomRange, type FreqScale, type View } from "./scale";
import { hitAnnotation, pickLevel } from "./render";
import { useLive } from "./store";
import type { Annotation, Matrix, Shape } from "./types";
import { tr } from "@/lib/i18n";

export type Tool = "select" | Shape | "erase";
export interface Selection {
  t0: number;
  t1: number;
  f0: number;
  f1: number;
}
export interface Picture {
  canvas: HTMLCanvasElement;
  view: View;
  scale: FreqScale;
}

export const LEFT = 64;
const BOTTOM = 24;
const FONT = '11px "IBM Plex Sans Variable", "Segoe UI", sans-serif';

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: Math.floor(el.clientWidth), h: Math.floor(el.clientHeight) });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

interface Props {
  picture: Picture | null;
  matrix: Matrix | null;
  view: View;
  scale: FreqScale;
  maxT: number;
  maxF: number;
  grid: boolean;
  title: ReactNode;
  tool?: Tool;
  color?: string;
  annotations?: Annotation[];
  selection?: Selection | null;
  marks?: { t: number; label: string }[];
  lines?: { f: number; label: string }[];
  onView: (v: View) => void;
  onSize?: (w: number, h: number) => void;
  onSelect?: (s: Selection | null) => void;
  onSeek?: (t: number) => void;
  onDraw?: (shape: Shape, points: [number, number][]) => void;
  onErase?: (a: Annotation) => void;
  children?: ReactNode;
  testId: string;
}

/** Spectrogram with axes. Wheel: time zoom. Ctrl + wheel: frequency zoom. Shift + wheel or middle drag: move. */
export function Plot(p: Props) {
  const { view, scale, picture, onView, onSize } = p;
  const [box, size] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [draft, setDraft] = useState<[number, number][] | null>(null);
  const drag = useRef<{ x: number; y: number; view: View; pan: boolean; pts: [number, number][] } | null>(null);
  const w = Math.max(0, size.w - LEFT);
  const h = Math.max(0, size.h - BOTTOM);
  const tool = p.tool ?? "select";

  useEffect(() => onSize?.(w, h), [w, h, onSize]);

  const x = useCallback((t: number) => LEFT + ((t - view.t0) / (view.t1 - view.t0)) * w, [view, w]);
  const y = useCallback((f: number) => h - freqToUnit(f, view, scale) * h, [view, scale, h]);
  const at = (e: { clientX: number; clientY: number }): [number, number, number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    const px = Math.min(size.w, Math.max(LEFT, e.clientX - r.left));
    const py = Math.min(h, Math.max(0, e.clientY - r.top));
    return [view.t0 + ((px - LEFT) / w) * (view.t1 - view.t0), Math.min(p.maxF, unitToFreq(1 - py / h, view, scale)), px, py];
  };

  // draw
  useEffect(() => {
    const c = canvas.current;
    if (!c || w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    g.save();
    g.beginPath();
    g.rect(LEFT, 0, w, h);
    g.clip();
    g.fillStyle = "#141414";
    g.fillRect(LEFT, 0, w, h);
    if (picture && picture.scale === scale) {
      // an older picture is stretched into place until the new one arrives
      const v = picture.view;
      const top = y(v.f1);
      g.imageSmoothingEnabled = false;
      g.drawImage(picture.canvas, x(v.t0), top, x(v.t1) - x(v.t0), y(v.f0) - top);
    }
    const tt = niceTicks(view.t0, view.t1, Math.max(2, Math.floor(w / 110)));
    const ft = freqTicks(view, scale, Math.max(2, Math.floor(h / 48)));
    if (p.grid) {
      g.strokeStyle = "rgba(255,255,255,.17)";
      g.lineWidth = 1;
      g.beginPath();
      for (const t of tt) g.rect(Math.round(x(t)) + 0.5, -1, 0, h + 2);
      for (const f of ft) g.rect(LEFT - 1, Math.round(y(f)) + 0.5, w + 2, 0);
      g.stroke();
    }
    g.font = FONT;
    const tags: number[][] = [];
    // with `tidy`, a label that would cover an earlier one is left out; zooming in brings it back
    const tag = (s: string, tx: number, ty: number, color: string, tidy = false) => {
      const tw = g.measureText(s).width;
      const bx = Math.min(Math.max(LEFT + 2, tx), size.w - tw - 12);
      const by = Math.min(Math.max(2, ty), h - 19);
      if (tidy && tags.some(([a, b, c]) => bx < a + c && a < bx + tw + 10 && Math.abs(by - b) < 17)) return;
      tags.push([bx, by, tw + 10]);
      g.fillStyle = "rgba(10,10,10,.86)";
      g.fillRect(bx, by, tw + 10, 17);
      g.fillStyle = color;
      g.fillText(s, bx + 5, by + 12.5);
    };
    const lines = (p.lines ?? []).filter((l) => l.f >= view.f0 && l.f <= view.f1);
    for (const l of lines) {
      g.strokeStyle = "rgba(255,255,255,.75)";
      g.setLineDash([2, 5]);
      g.beginPath();
      g.moveTo(LEFT, y(l.f));
      g.lineTo(size.w, y(l.f));
      g.stroke();
      g.setLineDash([]);
    }
    for (const l of lines) tag(l.label, size.w - 130, y(l.f) - 19, "#fff", true);
    for (const m of p.marks ?? []) {
      if (m.t < view.t0 || m.t > view.t1) continue;
      g.strokeStyle = "#ff6b6b";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(x(m.t), 0);
      g.lineTo(x(m.t), h);
      g.stroke();
      tag(m.label, x(m.t) + 4, 4, "#ff9d9d", true);
    }
    const s = p.selection;
    if (s) {
      const [sx, sy, sw, sh] = [x(s.t0), y(s.f1), x(s.t1) - x(s.t0), y(s.f0) - y(s.f1)];
      g.fillStyle = "rgba(255,255,255,.09)";
      g.fillRect(sx, sy, sw, sh);
      g.strokeStyle = "#fff";
      g.lineWidth = 1;
      g.setLineDash([5, 4]);
      g.strokeRect(Math.round(sx) + 0.5, Math.round(sy) + 0.5, Math.round(sw), Math.round(sh));
      g.setLineDash([]);
    }
    const shape = (kind: Shape, pts: [number, number][], color: string, label: string) => {
      const q = pts.map(([t, f]) => [x(t), y(f)] as const);
      if (!q.length) return;
      g.strokeStyle = color;
      g.fillStyle = color;
      g.lineWidth = 2;
      g.beginPath();
      if (kind === "note") g.arc(q[0][0], q[0][1], 5, 0, 7);
      else if (kind === "rect" && q[1]) g.rect(Math.min(q[0][0], q[1][0]), Math.min(q[0][1], q[1][1]), Math.abs(q[1][0] - q[0][0]), Math.abs(q[1][1] - q[0][1]));
      else q.forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b)));
      if (kind === "note") g.fill();
      else g.stroke();
      let text = label;
      if (kind === "measure" && pts[1]) text = `${label} Δt ${Math.abs(pts[1][0] - pts[0][0]).toFixed(3)} s · Δf ${fmtHz(Math.abs(pts[1][1] - pts[0][1]))}`.trim();
      if (text) tag(text, Math.min(...q.map((a) => a[0])) + 8, Math.min(...q.map((a) => a[1])) - 21, color);
    };
    for (const a of p.annotations ?? []) if (a.t_end >= view.t0 && a.t_start <= view.t1) shape(a.shape, a.points, a.color, a.label);
    if (draft && tool === "select") {
      const [[a, b], [c1, d]] = [draft[0], draft[draft.length - 1]];
      g.strokeStyle = "#fff";
      g.lineWidth = 1;
      g.strokeRect(Math.min(x(a), x(c1)), Math.min(y(b), y(d)), Math.abs(x(c1) - x(a)), Math.abs(y(d) - y(b)));
    } else if (draft && tool !== "erase" && tool !== "select") shape(tool, draft, p.color ?? "#f59e0b", "");
    g.restore();
    // axes
    g.font = FONT;
    g.fillStyle = "#c2c2c2";
    g.textAlign = "center";
    const step = tt.length > 1 ? tt[1] - tt[0] : view.t1 - view.t0;
    for (const t of tt) if (x(t) > LEFT + 12 && x(t) < size.w - 22) g.fillText(fmtTime(t, step), x(t), h + 16);
    g.textAlign = "right";
    g.textBaseline = "middle";
    for (const f of ft) g.fillText(f >= 1000 ? `${+(f / 1000).toFixed(3)} kHz` : tr("{0} Hz", +f.toFixed(2)), LEFT - 8, Math.min(h - 6, Math.max(7, y(f))));
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
  }, [size, w, h, x, y, view, scale, picture, p.grid, p.lines, p.marks, p.selection, p.annotations, p.color, draft, tool]);

  // React's wheel listener is passive; this one has to stop the page from scrolling
  const wheel = useRef<(e: WheelEvent) => void>(() => undefined);
  wheel.current = (e) => {
    e.preventDefault();
    const [t, f] = at(e);
    const delta = e.deltaY || e.deltaX;
    if (e.shiftKey) {
      const d = (Math.sign(delta) * (view.t1 - view.t0)) / 8;
      const [t0, t1] = zoomRange(view.t0 + d, view.t1 + d, 0, 1, 0, p.maxT, 0.01);
      onView({ ...view, t0, t1 });
    } else if (e.ctrlKey) {
      const [f0, f1] = zoomFreq(view, f, delta > 0 ? 1.25 : 0.8, p.maxF, scale);
      onView({ ...view, f0, f1 });
    } else {
      const [t0, t1] = zoomRange(view.t0, view.t1, t, delta > 0 ? 1.25 : 0.8, 0, p.maxT, Math.min(0.01, p.maxT));
      onView({ ...view, t0, t1 });
    }
  };
  useEffect(() => {
    const c = canvas.current;
    const on = (e: WheelEvent) => wheel.current(e);
    c?.addEventListener("wheel", on, { passive: false });
    return () => c?.removeEventListener("wheel", on);
  }, []);

  const move = (e: React.PointerEvent) => {
    const [t, f, px, py] = at(e);
    useLive.getState().set({ cursor: { t, f, db: p.matrix ? pickLevel(p.matrix, t, f) : null } });
    const d = drag.current;
    if (!d) return;
    if (d.pan) {
      const dt = ((d.x - px) / w) * (d.view.t1 - d.view.t0);
      const [t0, t1] = zoomRange(d.view.t0 + dt, d.view.t1 + dt, 0, 1, 0, p.maxT, 0.01);
      return onView({ ...view, t0, t1 });
    }
    if (tool === "free") {
      if (d.pts.length < 5000) d.pts.push([t, f]);
    } else if (Math.hypot(px - d.x, py - d.y) > 3 || d.pts.length > 1) d.pts = [d.pts[0], [t, f]];
    setDraft([...d.pts]);
  };

  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (!d || d.pan) return;
    const [t, f, px, py] = at(e);
    if (tool === "note") return p.onDraw?.("note", [[t, f]]);
    if (tool === "erase") {
      const hit = hitAnnotation(p.annotations ?? [], (a, b) => [x(a), y(b)], px, py);
      return hit ? p.onErase?.(hit) : undefined;
    }
    if (d.pts.length < 2) {
      p.onSelect?.(null);
      return p.onSeek?.(t);
    }
    if (tool === "select") {
      const [[a, b], [c1, g]] = [d.pts[0], d.pts[1]];
      return p.onSelect?.({ t0: Math.min(a, c1), t1: Math.max(a, c1), f0: Math.min(b, g), f1: Math.max(b, g) });
    }
    p.onDraw?.(tool, d.pts);
  };

  return (
    <div dir="ltr" className="relative min-h-0 flex-1" ref={box}>
      <canvas
        ref={canvas}
        data-testid={p.testId}
        role="img"
        aria-label={tr("Spectrogram: time across, frequency up, level as colour")}
        className={`absolute inset-0 h-full w-full touch-none ${tool === "erase" ? "cursor-pointer" : "cursor-crosshair"}`}
        onPointerDown={(e) => {
          if (e.button > 1) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const [t, f, px, py] = at(e);
          drag.current = { x: px, y: py, view, pan: e.button === 1, pts: [[t, f]] };
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          drag.current = null;
          setDraft(null);
        }}
        onPointerLeave={() => useLive.getState().set({ cursor: null })}
      />
      <Playhead view={view} width={w} bottom={BOTTOM} />
      <div className="pointer-events-none absolute top-2 start-[72px] max-w-[60%] truncate rounded bg-black/70 px-2 py-1 text-xs text-fg">{p.title}</div>
      {p.children}
    </div>
  );
}

export function Playhead({ view, width, bottom = 0 }: { view: { t0: number; t1: number }; width: number; bottom?: number }) {
  const time = useLive((s) => s.time);
  const u = (time - view.t0) / (view.t1 - view.t0);
  if (u < 0 || u > 1) return null;
  return <div className="pointer-events-none absolute top-0 w-px bg-accent" style={{ transform: `translateX(${LEFT + u * width}px)`, bottom, left: 0, boxShadow: "0 0 6px var(--color-accent)" }} />;
}

/** Vertical colour scale with the level under the cursor. */
export function ColourScale({ lut, lo, hi }: { lut: number[][]; lo: number; hi: number }) {
  const db = useLive((s) => s.cursor?.db ?? null);
  const stops = [0, 32, 64, 96, 128, 160, 192, 224, 255].map((i) => `rgb(${lut[i].join(",")}) ${(i / 255) * 100}%`).join(",");
  const pos = db === null ? null : Math.min(1, Math.max(0, (db - lo) / (hi - lo)));
  return (
    <div className="flex h-full flex-col" data-testid="colour-scale">
      <div className="relative ms-1 w-3.5 flex-1 rounded-sm" style={{ background: `linear-gradient(to top, ${stops})` }}>
        {niceTicks(lo, hi, 6).map((v) => (
          <span key={v} className="absolute start-5 -translate-y-1/2 text-[11px] whitespace-nowrap text-muted tabular-nums" style={{ bottom: `calc(${((v - lo) / (hi - lo)) * 100}% - 12px)` }}>
            {v}
          </span>
        ))}
        {pos !== null && <span className="absolute -start-1 h-0.5 w-5 bg-white" style={{ bottom: `${pos * 100}%` }} />}
      </div>
      <div className="h-6 pt-1.5 text-center text-[11px] text-faint">{tr("dBFS")}</div>
    </div>
  );
}

