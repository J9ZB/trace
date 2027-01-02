import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { DAY, HOUR, MIN, lowerBound, spanLabel, stack, ticks, wall } from "./scale";
import type { Lane, Mode, Prepared } from "./types";
import { caseUrl } from "@/lib/caseSwitch";
import { plural } from "@/lib/format";
import { tr, tx } from "@/lib/i18n";
import { useUi } from "@/lib/stores";
import { clockText } from "@/lib/time";

// ---------------------------------------------------------------- geometry

const LABEL_W = 96;
const AXIS_H = 40;
const MINIMAP_H = 34;
const LANE_PAD = 10;

interface LaneGeo {
  lane: Lane;
  label: string;
  rows: number;
  rowH: number;
  boxH: number;
  /** fixed box width; external events compute their own */
  w: number;
}

const LANES: LaneGeo[] = [
  { lane: "capture", label: tr("Files"), rows: 3, rowH: 56, boxH: 48, w: 48 },
  { lane: "post", label: tr("Posts"), rows: 3, rowH: 64, boxH: 56, w: 170 },
  { lane: "external", label: tr("Events"), rows: 4, rowH: 28, boxH: 22, w: 0 },
];

function laneTops() {
  const tops: Record<Lane, number> = { capture: 0, post: 0, external: 0 };
  let y = AXIS_H;
  for (const g of LANES) {
    tops[g.lane] = y;
    y += g.rows * g.rowH + LANE_PAD * 2;
  }
  return { tops, bottom: y };
}
let { tops: LANE_TOP, bottom: LANES_BOTTOM } = laneTops();
export let CANVAS_H = LANES_BOTTOM + MINIMAP_H + 8;

/** On a low window (a small laptop) each lane shows one row less, so the overview bar stays on screen. */
export function setLowLanes(low: boolean) {
  LANES.forEach((g, i) => (g.rows = [3, 3, 4][i] - (low ? 1 : 0)));
  ({ tops: LANE_TOP, bottom: LANES_BOTTOM } = laneTops());
  CANVAS_H = LANES_BOTTOM + MINIMAP_H + 8;
}

// ---------------------------------------------------------------- colours (read once from CSS variables)

interface Palette {
  bg: string; panel: string; panel2: string; raised: string; line: string; lineStrong: string; fg: string; muted: string;
  faint: string; accent: string; danger: string; warn: string; blue: string; purple: string;
}
function palette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
  return {
    bg: v("--color-bg", "#141414"), panel: v("--color-panel", "#222222"), panel2: v("--color-panel-2", "#272727"),
    raised: v("--color-raised", "#313131"), line: v("--color-line", "#363636"), lineStrong: v("--color-line-strong", "#4d4d4d"),
    fg: v("--color-fg", "#f4f4f4"), muted: v("--color-muted", "#c2c2c2"), faint: v("--color-faint", "#a3a3a3"),
    accent: v("--color-accent", "#ff4d4d"), danger: v("--color-danger", "#ff9d52"), warn: v("--color-warn", "#f2d94e"),
    blue: v("--color-blue", "#a9bfdc"), purple: "#a855f7",
  };
}

const KIND_COLOR: Record<string, keyof Palette> = { image: "blue", video: "accent", audio: "warn" };
const FONT = "'IBM Plex Sans Variable', ui-sans-serif, system-ui, sans-serif";
const MONO = "'IBM Plex Mono', ui-monospace, monospace";

// ---------------------------------------------------------------- component

export interface TimelineHandle {
  fit: () => void;
  zoomTo: (spanMs: number) => void;
  view: () => { start: number; end: number };
  toPNG: (header: string[]) => string;
  centerOn: (t: number) => void;
}

interface Props {
  items: Prepared[];
  /** the window is low: see setLowLanes */
  low: boolean;
  mode: Mode;
  zone: string;
  selected: Set<string>;
  onSelect: (keys: string[], additive: boolean) => void;
  until: number | null;
  onUntil: (t: number | null) => void;
  onView?: (v: { start: number; end: number }) => void;
}

interface Laid {
  p: Prepared;
  lane: Lane;
  x: number; // px from origin at current scale (no pan)
  w: number;
  row: number;
  stack: number;
  folded: boolean;
  fold: number;
}

interface Hit {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  laid: Laid;
}

type Drag =
  | { kind: "pan"; startX: number; startView: number; moved: boolean; additive: boolean; downKey: string | null }
  | { kind: "until" }
  | { kind: "minimap" };

declare global {
  interface Window {
    /** Render statistics, read by the performance test. */
    __timelineStats?: { draws: number; totalMs: number; lastMs: number; maxMs: number; items: number; visible: number };
    /** Read-only view of what is drawn (CSS px, relative to the canvas) and the axis ticks, for tests. */
    __timeline?: { hits: () => { key: string; x: number; y: number; w: number; h: number }[]; ticks: () => { t: number; label: string; major: boolean }[] };
  }
}

export const TimelineCanvas = forwardRef<TimelineHandle, Props>(function TimelineCanvas(
  { items, low, mode, zone, selected, onSelect, until, onUntil, onView },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clock = useUi((s) => s.clock);
  const [width, setWidth] = useState(800);
  const [tip, setTip] = useState<{ x: number; y: number; laid: Laid } | null>(null);

  // full extent of the data
  const extent = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of items) {
      for (const t of [p.t, p.tEnd, p.capture, p.post]) {
        if (t == null) continue;
        if (t < lo) lo = t;
        if (t > hi) hi = t;
      }
    }
    if (!Number.isFinite(lo)) {
      const now = Date.now();
      return { lo: now - DAY, hi: now };
    }
    if (hi - lo < HOUR) return { lo: lo - 30 * MIN, hi: hi + 30 * MIN };
    return { lo, hi };
  }, [items]);
  const origin = extent.lo;

  // the view: left edge time + scale. Kept in refs so panning never re-renders React.
  const view = useRef({ start: extent.lo, msPerPx: 60_000 });
  const innerW = Math.max(100, width - LABEL_W);
  const dirty = useRef(true);
  const prevInnerW = useRef(0);
  const pal = useRef<Palette | null>(null);
  const thumbs = useRef(new Map<number, HTMLImageElement | "loading" | "error">());
  const textCache = useRef(new Map<string, { lines: string[]; w?: number }>());
  const hits = useRef<Hit[]>([]);
  const lastTicks = useRef<{ t: number; label: string; major: boolean }[]>([]);
  const drag = useRef<Drag | null>(null);
  const layoutRef = useRef<{ msPerPx: number; byLane: Record<Lane, Laid[]> } | null>(null);
  const props = useRef({ items, mode, zone, selected, until, innerW, origin, extent });
  props.current = { items, mode, zone, selected, until, innerW, origin, extent };

  const invalidate = useCallback(() => {
    dirty.current = true;
  }, []);

  const emitView = useRef<number | null>(null);
  const reportView = useCallback(() => {
    if (!onView || emitView.current !== null) return;
    emitView.current = window.setTimeout(() => {
      emitView.current = null;
      const v = view.current;
      onView({ start: v.start, end: v.start + props.current.innerW * v.msPerPx });
    }, 120);
  }, [onView]);

  const clampScale = (ms: number) => Math.min(Math.max(ms, (10 * MIN) / innerW), (5 * 365 * DAY) / innerW);

  const fit = useCallback(() => {
    // leave room on the right for the widest box (a post card) so the last items are fully visible
    const { lo, hi } = props.current.extent;
    const span = Math.max(hi - lo, HOUR);
    const left = 24;
    const right = 190;
    const ms = clampScale(span / Math.max(100, props.current.innerW - left - right));
    view.current = { start: lo - left * ms, msPerPx: ms };
    invalidate();
    reportView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invalidate, reportView, innerW]);

  const zoomAt = useCallback(
    (factor: number, px: number) => {
      const v = view.current;
      const tAt = v.start + px * v.msPerPx;
      const ms = clampScale(v.msPerPx * factor);
      view.current = { start: tAt - px * ms, msPerPx: ms };
      invalidate();
      reportView();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [invalidate, reportView, innerW],
  );

  useImperativeHandle(ref, () => ({
    fit,
    zoomTo: (spanMs: number) => {
      const v = view.current;
      const center = v.start + (innerW * v.msPerPx) / 2;
      const ms = clampScale(spanMs / innerW);
      view.current = { start: center - (innerW * ms) / 2, msPerPx: ms };
      invalidate();
      reportView();
    },
    centerOn: (t: number) => {
      const v = view.current;
      view.current = { ...v, start: t - (innerW * v.msPerPx) / 2 };
      invalidate();
      reportView();
    },
    view: () => ({ start: view.current.start, end: view.current.start + innerW * view.current.msPerPx }),
    toPNG: (header: string[]) => {
      const src = canvasRef.current!;
      const dpr = src.width / width;
      const headH = 22 * header.length + 16;
      const out = document.createElement("canvas");
      out.width = src.width;
      out.height = src.height + headH * dpr;
      const c = out.getContext("2d")!;
      const p = pal.current ?? palette();
      c.fillStyle = p.bg;
      c.fillRect(0, 0, out.width, out.height);
      c.scale(dpr, dpr);
      c.fillStyle = p.fg;
      header.forEach((line, i) => {
        c.font = `${i === 0 ? "600 15px" : "12px"} ${FONT}`;
        c.fillStyle = i === 0 ? p.fg : p.muted;
        c.fillText(line, 12, 22 + i * 22);
      });
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(src, 0, headH * dpr);
      return out.toDataURL("image/png");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [fit, invalidate, reportView, innerW, width]);

  // fit when the data set changes (first load, mode switch, filter)
  const fittedFor = useRef<string>("");
  useEffect(() => {
    // re-fit when the extent of the data changes (first load, items added outside the view, account filter);
    // switching mode or editing an item inside the range keeps the examiner's current view
    const sig = `${extent.lo}|${extent.hi}`;
    if (fittedFor.current !== sig && width > 200) {
      fittedFor.current = sig;
      fit();
    }
    textCache.current.clear();
    layoutRef.current = null;
    invalidate();
  }, [items, extent, width, low, fit, invalidate]);

  useEffect(invalidate, [mode, zone, clock, selected, until, invalidate]);

  // size
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(CANVAS_H * dpr);
    c.style.width = `${width}px`;
    c.style.height = `${CANVAS_H}px`;
    // keep the same time window when the canvas is resized (e.g. the side panel opens or closes)
    const iw = Math.max(100, width - LABEL_W);
    if (prevInnerW.current && prevInnerW.current !== iw) {
      view.current = { ...view.current, msPerPx: (view.current.msPerPx * prevInnerW.current) / iw };
      reportView();
    }
    prevInnerW.current = iw;
    invalidate();
  }, [width, low, invalidate, reportView]);

  // ------------------------------------------------------------ layout (only when the scale changes)

  const layout = useCallback((msPerPx: number, ctx: CanvasRenderingContext2D) => {
    const { items: list, origin: o } = props.current;
    const byLane: Record<Lane, Laid[]> = { capture: [], post: [], external: [] };
    for (const p of list) {
      const g = LANES.find((l) => l.lane === p.item.lane)!;
      const x = (p.t - o) / msPerPx;
      let w = g.w;
      if (g.lane === "external") {
        let c = textCache.current.get(p.item.key);
        if (!c?.w) {
          ctx.font = `12px ${FONT}`;
          c = { lines: c?.lines ?? [], w: Math.min(ctx.measureText(p.item.title).width + 18, 240) };
          textCache.current.set(p.item.key, c);
        }
        const dur = p.tEnd ? (p.tEnd - p.t) / msPerPx : 0;
        w = Math.max(dur, c.w ?? 60, 14);
      }
      byLane[g.lane].push({ p, lane: g.lane, x, w, row: 0, stack: 0, folded: false, fold: 0 });
    }
    for (const g of LANES) {
      const arr = byLane[g.lane];
      arr.sort((a, b) => a.x - b.x);
      const { placements, folds } = stack(arr, g.rows);
      arr.forEach((l, i) => {
        l.row = placements[i].row;
        l.stack = placements[i].stack;
        l.folded = placements[i].folded;
        l.fold = folds.get(i) ?? 0;
      });
    }
    layoutRef.current = { msPerPx, byLane };
  }, []);

  // ------------------------------------------------------------ draw

  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const t0 = performance.now();
    if (!pal.current) pal.current = palette();
    const P = pal.current;
    const { mode: m, zone: z, selected: sel, until: u, innerW: iw, origin: o, extent: ext } = props.current;
    const v = view.current;
    const dpr = c.width / width;
    if (!layoutRef.current || layoutRef.current.msPerPx !== v.msPerPx) layout(v.msPerPx, ctx);
    const L = layoutRef.current!;
    const viewEnd = v.start + iw * v.msPerPx;
    const panPx = (v.start - o) / v.msPerPx; // origin-relative px of the left edge
    const X = (t: number) => LABEL_W + (t - v.start) / v.msPerPx;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = P.bg;
    ctx.fillRect(0, 0, width, CANVAS_H);

    // lane backgrounds
    LANES.forEach((g, i) => {
      const top = LANE_TOP[g.lane];
      const h = g.rows * g.rowH + LANE_PAD * 2;
      ctx.fillStyle = i % 2 ? P.panel : P.panel2;
      ctx.fillRect(LABEL_W, top, iw, h);
      ctx.fillStyle = P.line;
      ctx.fillRect(0, top + h - 1, width, 1);
    });

    // ticks + grid
    const tk = ticks(v.start, viewEnd, v.msPerPx, z);
    lastTicks.current = tk;
    ctx.font = `11px ${MONO}`;
    ctx.textBaseline = "middle";
    for (const t of tk) {
      const x = Math.round(X(t.t)) + 0.5;
      ctx.fillStyle = t.major ? P.lineStrong : P.line;
      ctx.fillRect(x, AXIS_H - (t.major ? 14 : 8), 1, LANES_BOTTOM - AXIS_H + (t.major ? 14 : 8));
      ctx.fillStyle = t.major ? P.fg : P.muted;
      ctx.fillText(t.label, x + 4, AXIS_H - 20);
    }
    // date context at the left of the axis
    const w0 = wall(v.start + 30 * v.msPerPx, z);
    ctx.fillStyle = P.faint;
    ctx.font = `10px ${FONT}`;
    ctx.fillText(`${w0.y}-${String(w0.mo + 1).padStart(2, "0")}-${String(w0.d).padStart(2, "0")}`, LABEL_W + 4, 10);
    ctx.fillStyle = P.line;
    ctx.fillRect(0, AXIS_H - 1, width, 1);

    // items
    const hitList: Hit[] = [];
    let visible = 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(LABEL_W, AXIS_H, iw, LANES_BOTTOM - AXIS_H);
    ctx.clip();

    // connectors first (under the boxes): capture time ↔ post time
    const capG = LANES[0];
    const postTop = LANE_TOP.post + LANE_PAD;
    ctx.lineWidth = 1;
    for (const l of L.byLane.capture) {
      const p = l.p;
      if (p.capture === null || p.post === null || l.folded) continue;
      const a = Math.min(p.capture, p.post);
      const b = Math.max(p.capture, p.post);
      if (b < v.start || a > viewEnd) continue;
      const bx = LABEL_W + l.x - panPx + l.w / 2;
      const by = LANE_TOP.capture + LANE_PAD + l.row * capG.rowH + capG.boxH;
      const other = m === "capture" ? p.post : p.capture;
      const ox = X(other);
      const oy = m === "capture" ? postTop : LANE_TOP.capture + LANE_PAD - 2;
      const bad = p.item.flag === "capture_after_post";
      ctx.strokeStyle = bad ? P.danger : sel.has(p.item.key) ? P.accent : P.lineStrong;
      ctx.globalAlpha = u !== null && p.t > u ? 0.25 : bad || sel.has(p.item.key) ? 1 : 0.7;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.bezierCurveTo(bx, by + 24, ox, oy - 24, ox, oy);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillRect(ox - 2, oy - 2, 4, 4);
    }
    ctx.globalAlpha = 1;

    for (const g of LANES) {
      const arr = L.byLane[g.lane];
      // first box that could reach into view (external bars can be long: scan back by the longest width)
      const maxW = g.lane === "external" ? arr.reduce((mx, l) => Math.max(mx, l.w), 0) : g.w;
      let i = lowerBound(arr, panPx - maxW - 4, (l) => l.x);
      const right = panPx + iw;
      const laneY = LANE_TOP[g.lane] + LANE_PAD;
      for (; i < arr.length && arr[i].x <= right; i++) {
        const l = arr[i];
        if (l.folded || l.x + l.w < panPx) continue;
        visible++;
        const x = LABEL_W + l.x - panPx;
        const y = laneY + l.row * g.rowH;
        const it = l.p.item;
        const after = u !== null && l.p.t > u;
        ctx.globalAlpha = after ? 0.22 : 1;
        if (g.lane === "capture") drawMedia(ctx, P, l, x, y, g, thumbs.current, invalidate);
        else if (g.lane === "post") drawPost(ctx, P, l, x, y, g, z, textCache.current);
        else drawEvent(ctx, P, l, x, y, g);
        // selection
        if (sel.has(it.key)) {
          ctx.strokeStyle = P.accent;
          ctx.lineWidth = 2;
          ctx.setLineDash([]);
          ctx.strokeRect(x - 2, y - 2, l.w + 4, g.boxH + 4);
        }
        // stack number and fold badge
        if (l.stack > 0) badge(ctx, P, x - 3, y - 9, String(l.stack), P.lineStrong, P.fg, true);
        if (l.fold > 0) {
          ctx.font = `600 9px ${FONT}`;
          const bw = Math.max(12, ctx.measureText(`+${l.fold}`).width + 7);
          badge(ctx, P, x + l.w - bw - 3, y + (g.boxH - 12) / 2, `+${l.fold}`, P.accent, P.bg, true);
        }
        ctx.globalAlpha = 1;
        hitList.push({ key: it.key, x, y, w: l.w, h: g.boxH, laid: l });
      }
    }
    ctx.restore();

    // lane labels
    LANES.forEach((g) => {
      const top = LANE_TOP[g.lane];
      const h = g.rows * g.rowH + LANE_PAD * 2;
      ctx.fillStyle = P.panel;
      ctx.fillRect(0, top, LABEL_W, h - 1);
      ctx.fillStyle = g.lane === "external" ? P.purple : g.lane === "post" ? P.fg : P.accent;
      ctx.font = `600 12px ${FONT}`;
      ctx.fillText(g.label, 12, top + 18);
      ctx.fillStyle = P.faint;
      ctx.font = `11px ${FONT}`;
      const n = L.byLane[g.lane].length;
      ctx.fillText(plural(n, "item"), 12, top + 34);
      if (g.lane === "capture") ctx.fillText(m === "capture" ? tr("by time taken") : tr("by time posted"), 12, top + 50);
    });
    ctx.fillStyle = P.lineStrong;
    ctx.fillRect(LABEL_W - 1, AXIS_H, 1, LANES_BOTTOM - AXIS_H);

    // until marker
    if (u !== null) {
      const x = X(u);
      if (x >= LABEL_W && x <= LABEL_W + iw) {
        ctx.fillStyle = P.warn;
        ctx.fillRect(Math.round(x) - 1, AXIS_H - 6, 2, LANES_BOTTOM - AXIS_H + 6);
        ctx.beginPath();
        ctx.moveTo(x - 7, AXIS_H - 14);
        ctx.lineTo(x + 7, AXIS_H - 14);
        ctx.lineTo(x, AXIS_H - 4);
        ctx.closePath();
        ctx.fill();
        ctx.font = `600 10px ${FONT}`;
        const w = wall(u, z);
        const label = tr("Until {0}", clockText(w.h, w.mi));
        const wide = ctx.measureText(label).width;
        ctx.fillStyle = P.panel;
        const at = x + 9 + wide > LABEL_W + iw ? x - 9 - wide : x + 9;
        ctx.fillRect(at - 3, AXIS_H - 20, wide + 6, 14);
        ctx.fillStyle = P.warn;
        ctx.fillText(label, at, AXIS_H - 9);
      }
    }

    // minimap: density of all items over the full extent, plus the view window
    const mmY = LANES_BOTTOM + 6;
    const mmW = iw;
    const span = Math.max(ext.hi - ext.lo, 1);
    const pad = span * 0.02;
    const mLo = ext.lo - pad;
    const mSpan = span + 2 * pad;
    ctx.fillStyle = P.panel2;
    ctx.fillRect(LABEL_W, mmY, mmW, MINIMAP_H - 4);
    const bins = Math.max(1, Math.floor(mmW / 3));
    const counts: Record<Lane, Uint16Array> = { capture: new Uint16Array(bins), post: new Uint16Array(bins), external: new Uint16Array(bins) };
    let maxC = 1;
    for (const g of LANES) {
      for (const l of L.byLane[g.lane]) {
        const b = Math.min(bins - 1, Math.max(0, Math.floor(((l.p.t - mLo) / mSpan) * bins)));
        const n = ++counts[g.lane][b];
        if (n > maxC) maxC = n;
      }
    }
    const laneColor: Record<Lane, string> = { capture: P.accent, post: P.fg, external: P.purple };
    const bandH = (MINIMAP_H - 6) / 3;
    LANES.forEach((g, li) => {
      ctx.fillStyle = laneColor[g.lane];
      const arr = counts[g.lane];
      for (let b = 0; b < bins; b++) {
        if (!arr[b]) continue;
        ctx.globalAlpha = 0.25 + 0.75 * Math.min(1, arr[b] / maxC);
        ctx.fillRect(LABEL_W + b * 3, mmY + 1 + li * bandH, 2, bandH - 1);
      }
    });
    ctx.globalAlpha = 1;
    const vx0 = LABEL_W + ((v.start - mLo) / mSpan) * mmW;
    const vx1 = LABEL_W + ((viewEnd - mLo) / mSpan) * mmW;
    ctx.strokeStyle = P.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.max(LABEL_W, vx0), mmY, Math.max(4, Math.min(LABEL_W + mmW, vx1) - Math.max(LABEL_W, vx0)), MINIMAP_H - 4);
    ctx.fillStyle = P.faint;
    ctx.font = `10px ${FONT}`;
    ctx.fillText(tr("Overview"), 12, mmY + 8);
    ctx.fillText(spanLabel(viewEnd - v.start), 12, mmY + 22);

    hits.current = hitList;
    const ms = performance.now() - t0;
    const s = (window.__timelineStats ??= { draws: 0, totalMs: 0, lastMs: 0, maxMs: 0, items: 0, visible: 0 });
    s.draws++;
    s.totalMs += ms;
    s.lastMs = ms;
    s.maxMs = Math.max(s.maxMs, ms);
    s.items = props.current.items.length;
    s.visible = visible;
  }, [width, layout, invalidate]);

  useEffect(() => {
    window.__timeline = {
      hits: () => hits.current.map(({ key, x, y, w, h }) => ({ key, x, y, w, h })),
      ticks: () => lastTicks.current,
    };
    return () => {
      delete window.__timeline;
    };
  }, []);

  // render loop: draw only when something changed
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      if (dirty.current) {
        dirty.current = false;
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [draw]);

  // ------------------------------------------------------------ input

  const hitAt = (x: number, y: number): Hit | null => {
    for (let i = hits.current.length - 1; i >= 0; i--) {
      const h = hits.current[i];
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return h;
    }
    return null;
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const timeAtX = (x: number) => view.current.start + (x - LABEL_W) * view.current.msPerPx;
  const minimapTime = (x: number) => {
    const { extent: ext, innerW: iw } = props.current;
    const span = Math.max(ext.hi - ext.lo, 1);
    const pad = span * 0.02;
    return ext.lo - pad + ((x - LABEL_W) / iw) * (span + 2 * pad);
  };
  const centerAt = (t: number) => {
    view.current = { ...view.current, start: t - (props.current.innerW * view.current.msPerPx) / 2 };
    invalidate();
    reportView();
  };

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { x } = local(e);
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
        const d = e.shiftKey ? e.deltaY : e.deltaX;
        view.current = { ...view.current, start: view.current.start + d * view.current.msPerPx };
        invalidate();
        reportView();
      } else zoomAt(Math.exp(e.deltaY * 0.0015), Math.max(0, x - LABEL_W));
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [zoomAt, invalidate, reportView]);

  const onPointerDown = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    try {
      canvasRef.current!.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers (tests) cannot be captured */
    }
    setTip(null);
    if (y >= LANES_BOTTOM) {
      drag.current = { kind: "minimap" };
      centerAt(minimapTime(x));
      return;
    }
    if (until !== null && y <= AXIS_H + 4 && Math.abs(x - (LABEL_W + (until - view.current.start) / view.current.msPerPx)) < 9) {
      drag.current = { kind: "until" };
      return;
    }
    const h = x > LABEL_W ? hitAt(x, y) : null;
    drag.current = { kind: "pan", startX: x, startView: view.current.start, moved: false, additive: e.ctrlKey || e.metaKey || e.shiftKey, downKey: h?.key ?? null };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const d = drag.current;
    if (!d) {
      const h = x > LABEL_W ? hitAt(x, y) : null;
      setTip((cur) => (h ? (cur?.laid === h.laid && Math.abs(cur.x - x) < 2 ? cur : { x, y, laid: h.laid }) : null));
      canvasRef.current!.style.cursor = h ? "pointer" : until !== null && y <= AXIS_H + 4 && Math.abs(x - (LABEL_W + (until - view.current.start) / view.current.msPerPx)) < 9 ? "ew-resize" : "grab";
      return;
    }
    if (d.kind === "minimap") centerAt(minimapTime(x));
    else if (d.kind === "until") {
      onUntil(timeAtX(Math.min(Math.max(x, LABEL_W), LABEL_W + props.current.innerW)));
    } else {
      const dx = x - d.startX;
      if (Math.abs(dx) > 3) d.moved = true;
      if (d.moved) {
        view.current = { ...view.current, start: d.startView - dx * view.current.msPerPx };
        canvasRef.current!.style.cursor = "grabbing";
        invalidate();
        reportView();
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (canvasRef.current!.hasPointerCapture(e.pointerId)) canvasRef.current!.releasePointerCapture(e.pointerId);
    if (d?.kind === "pan" && !d.moved) onSelect(d.downKey ? [d.downKey] : [], d.additive);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const v = view.current;
    const step = innerW * v.msPerPx * 0.15;
    if (e.key === "ArrowLeft") view.current = { ...v, start: v.start - step };
    else if (e.key === "ArrowRight") view.current = { ...v, start: v.start + step };
    else if (e.key === "+" || e.key === "=") return zoomAt(0.8, innerW / 2);
    else if (e.key === "-") return zoomAt(1.25, innerW / 2);
    else if (e.key === "Escape") return onSelect([], false);
    else return;
    e.preventDefault();
    invalidate();
    reportView();
  };

  return (
    <div dir="ltr" ref={wrapRef} className="relative select-none" data-testid="timeline-canvas-wrap">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="img"
        aria-label={tr("Timeline. Drag to pan, mouse wheel to zoom, click an item to select it; arrow keys pan, + and - zoom.")}
        data-testid="timeline-canvas"
        className="block outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => !drag.current && setTip(null)}
        onKeyDown={onKeyDown}
      />
      {tip && <Tooltip tip={tip} zone={zone} mode={mode} width={width} />}
    </div>
  );
});

// ---------------------------------------------------------------- drawing helpers

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function badge(ctx: CanvasRenderingContext2D, _P: Palette, x: number, y: number, text: string, bg: string, fg: string, small = false) {
  const h = small ? 12 : 14;
  ctx.font = `600 ${small ? 9 : 10}px ${FONT}`;
  const w = Math.max(h, ctx.measureText(text).width + 7);
  ctx.fillStyle = bg;
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + (w - ctx.measureText(text).width) / 2, y + h / 2 + 0.5);
}

function drawMedia(
  ctx: CanvasRenderingContext2D, P: Palette, l: Laid, x: number, y: number, g: LaneGeo,
  thumbs: Map<number, HTMLImageElement | "loading" | "error">, invalidate: () => void,
) {
  const it = l.p.item;
  const s = g.boxH;
  ctx.fillStyle = P.raised;
  roundRect(ctx, x, y, s, s, 4);
  ctx.fill();
  const id = it.evidence_id!;
  if (it.has_thumb) {
    const img = thumbs.get(id);
    if (img === undefined) {
      const im = new Image();
      thumbs.set(id, "loading");
      im.onload = () => {
        thumbs.set(id, im);
        invalidate();
      };
      im.onerror = () => thumbs.set(id, "error");
      im.src = caseUrl(`/api/evidence/${id}/thumb`);
    } else if (img instanceof HTMLImageElement) {
      // cover-crop into the square
      const r = Math.min(img.width, img.height);
      ctx.save();
      roundRect(ctx, x, y, s, s, 4);
      ctx.clip();
      ctx.drawImage(img, (img.width - r) / 2, (img.height - r) / 2, r, r, x, y, s, s);
      ctx.restore();
    }
  }
  if (it.kind !== "image") {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(x, y + s - 14, s, 14);
    ctx.fillStyle = "#fff";
    ctx.font = `600 9px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.fillText(it.kind === "video" ? tr("▶ VIDEO") : tr("♪ AUDIO"), x + 4, y + s - 7);
  }
  const bad = it.flag === "capture_after_post";
  ctx.lineWidth = bad ? 2 : 1.5;
  ctx.strokeStyle = bad ? P.danger : (P[KIND_COLOR[it.kind] ?? "muted"] as string);
  ctx.setLineDash(it.weak || l.p.fallback ? [4, 3] : []);
  roundRect(ctx, x + 0.5, y + 0.5, s - 1, s - 1, 4);
  ctx.stroke();
  ctx.setLineDash([]);
  if (bad) badge(ctx, P, x + s - 10, y + s - 10, "!", P.danger, P.bg);
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxW) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length > maxLines) lines.length = maxLines;
  const last = lines.length - 1;
  if (last >= 0 && (lines.join(" ").length < text.replace(/\s+/g, " ").trim().length || ctx.measureText(lines[last]).width > maxW)) {
    let s = lines[last];
    while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
    lines[last] = `${s}…`;
  }
  return lines;
}

function drawPost(ctx: CanvasRenderingContext2D, P: Palette, l: Laid, x: number, y: number, g: LaneGeo, zone: string, cache: Map<string, { lines: string[]; w?: number }>) {
  const it = l.p.item;
  ctx.fillStyle = P.raised;
  roundRect(ctx, x, y, l.w, g.boxH, 5);
  ctx.fill();
  ctx.strokeStyle = P.lineStrong;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = P.fg;
  ctx.fillRect(x, y + 6, 2, g.boxH - 12);
  const w = wall(l.p.t, zone);
  ctx.textBaseline = "alphabetic";
  ctx.font = `10px ${MONO}`;
  ctx.fillStyle = P.muted;
  const head = `${clockText(w.h, w.mi)}  ${it.account ? `@${it.account.handle}` : it.platform ?? ""}`;
  ctx.fillText(head.length > 26 ? `${head.slice(0, 25)}…` : head, x + 8, y + 13);
  if (it.has_text) badge(ctx, P, x + l.w - 20, y + 3, "T", P.lineStrong, P.fg);
  let c = cache.get(it.key);
  if (!c || !c.lines.length) {
    ctx.font = `12px ${FONT}`;
    const tags = (it.hashtags ?? []).slice(0, 3).map((h) => `#${h}`).join(" ");
    const body = it.text || it.title || tr("(no text)");
    const lines = wrap(ctx, body, l.w - 14, tags ? 1 : 2);
    if (tags) lines.push(tags);
    c = { lines, w: c?.w };
    cache.set(it.key, c);
  }
  ctx.font = `12px ${FONT}`;
  c.lines.forEach((line, i) => {
    const isTag = i > 0 && line.startsWith("#");
    ctx.fillStyle = isTag ? P.accent : it.text ? P.fg : P.faint;
    ctx.fillText(line, x + 8, y + 30 + i * 15);
  });
}

function drawEvent(ctx: CanvasRenderingContext2D, P: Palette, l: Laid, x: number, y: number, g: LaneGeo) {
  const it = l.p.item;
  const color = it.color || P.purple;
  ctx.globalAlpha *= 1;
  ctx.fillStyle = color + "33";
  roundRect(ctx, x, y, l.w, g.boxH, 4);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 3, g.boxH);
  if (it.kind === "note") {
    ctx.strokeStyle = color;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    roundRect(ctx, x + 0.5, y + 0.5, l.w - 1, g.boxH - 1, 4);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 6, y, l.w - 8, g.boxH);
  ctx.clip();
  ctx.fillStyle = P.fg;
  ctx.font = `12px ${FONT}`;
  ctx.textBaseline = "middle";
  // keep the title readable when the bar starts left of the view
  ctx.fillText(it.title, Math.max(x + 8, Math.min(LABEL_W + 6, x + l.w - 40)), y + g.boxH / 2 + 1);
  ctx.restore();
}

// ---------------------------------------------------------------- tooltip

function fmt(t: number, zone: string) {
  const w = wall(t, zone);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo + 1)}-${p(w.d)} ${clockText(w.h, w.mi, w.s)}`;
}

function Tooltip({ tip, zone, mode, width }: { tip: { x: number; y: number; laid: Laid }; zone: string; mode: Mode; width: number }) {
  const { p } = tip.laid;
  const it = p.item;
  const left = Math.min(tip.x + 14, width - 300);
  const gap = p.capture !== null && p.post !== null ? p.post - p.capture : null;
  return (
    <div className="pointer-events-none absolute z-10 w-72 rounded-md border border-line-strong bg-panel p-2.5 text-xs shadow-xl" style={{ left, top: tip.y + 14 }} data-testid="timeline-tooltip">
      <div className="truncate font-medium" dir="auto">{it.lane === "post" ? (it.text || it.title || tr("Post")) : it.title}</div>
      <div className="mono mt-1 text-xs text-muted">{fmt(p.t, zone)}{p.tEnd ? ` → ${fmt(p.tEnd, zone)}` : ""}</div>
      {it.lane === "capture" && (
        <div className="mt-1 space-y-0.5 text-xs">
          {p.capture !== null && <div className="text-muted">{tx("Taken {0}", fmt(p.capture, zone))}</div>}
          {p.post !== null && <div className="text-muted">{tx("Posted {0}", fmt(p.post, zone))}</div>}
          {gap !== null && (
            <div className={gap < 0 ? "font-medium text-danger" : "text-fg"}>
              {gap < 0 ? tr("Taken {0} after it was posted, which cannot be right", spanLabel(-gap)) : tr("Posted {0} after it was taken", spanLabel(gap))}
            </div>
          )}
          {p.fallback && <div className="text-warn">{mode === "capture" ? tr("The time it was taken is not known. Placed at the time it was posted.") : tr("The time it was posted is not known. Placed at the time it was taken.")}</div>}
        </div>
      )}
      <div className={`mt-1 text-xs ${it.weak ? "text-warn" : "text-faint"}`}>{it.time_source}{it.weak ? tr(" (weak)") : ""}</div>
    </div>
  );
}
