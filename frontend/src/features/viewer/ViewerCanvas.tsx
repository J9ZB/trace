import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Interp, RenderReport, StepValues } from "./types";
import { constrain, fit, toImage, toScreen, zoomAt, zoomTo, type View } from "./viewport";
import { ask } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { tr } from "@/lib/i18n";

/** Interactive overlays used while editing a step (values are fractions of the displayed image). */
export type Tool =
  | { kind: "crop"; x: number; y: number; w: number; h: number; round?: boolean }
  | { kind: "band"; top: number; bottom: number }
  | { kind: "points"; points: [number, number][] };

/** A box drawn over the image (object detections, OCR words), in source-image pixels. */
export interface OverlayBox {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  /** highlighted (e.g. a word that matched the search) */
  hit?: boolean;
}

export interface HoverInfo {
  x: number;
  y: number;
  rgb: [number, number, number] | null;
}

export interface CanvasState {
  view: View;
  width: number;
  height: number;
  loading: boolean;
  error: string | null;
  report: RenderReport | null;
}

export interface ViewerCanvasHandle {
  fit: () => void;
  zoomTo: (scale: number) => void;
  zoomBy: (factor: number) => void;
}

interface Props {
  evidenceId: number;
  frame: number | null;
  recipe: StepValues[];
  compare: boolean;
  interp: Interp;
  tool: Tool | null;
  onToolChange: (t: Tool) => void;
  video: HTMLVideoElement | null;
  playing: boolean;
  onState: (s: CanvasState) => void;
  onHover: (h: HoverInfo | null) => void;
  /** boxes to draw over the image (source pixels); empty for none */
  boxes?: OverlayBox[];
}

const BG = "#141414";
const ACCENT = "#ff4d4d";

export function renderUrl(id: number, recipe: StepValues[], frame: number | null): string {
  const q = new URLSearchParams();
  if (recipe.length) q.set("recipe", JSON.stringify(recipe));
  if (frame !== null) q.set("frame", String(frame));
  const s = q.toString();
  return `/api/viewer/${id}/render${s ? `?${s}` : ""}`;
}

interface Loaded {
  url: string;
  bmp: ImageBitmap;
  report: RenderReport | null;
}

/** Fetch a rendered PNG as an ImageBitmap; keeps the previous bitmap on screen while the next one loads. */
function useBitmap(url: string | null) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!url) {
      setLoaded(null);
      setError(null);
      setLoading(false);
      return;
    }
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await ask(caseUrl(url), { signal: ctl.signal });
        if (!res.ok) {
          let msg = res.statusText;
          try {
            const j = await res.json();
            msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
          } catch {
            /* not JSON */
          }
          throw new Error(msg);
        }
        const hdr = res.headers.get("X-Trace-Report");
        const report = hdr ? (JSON.parse(hdr) as RenderReport) : null;
        const bmp = await createImageBitmap(await res.blob());
        if (ctl.signal.aborted) return;
        setLoaded({ url, bmp, report });
        setLoading(false);
      } catch (e) {
        if (ctl.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      }
    })();
    return () => ctl.abort();
  }, [url]);
  return { loaded, loading, error };
}

type Drag =
  | { kind: "pan"; sx: number; sy: number; v: View }
  | { kind: "divider" }
  | { kind: "crop-new"; ix: number; iy: number }
  | { kind: "crop-move"; ix: number; iy: number; start: Tool & { kind: "crop" } }
  | { kind: "crop-corner"; corner: number; start: Tool & { kind: "crop" } }
  | { kind: "band-line"; which: "top" | "bottom" }
  | { kind: "band-new"; iy: number }
  | { kind: "point"; index: number };

export const ViewerCanvas = forwardRef<ViewerCanvasHandle, Props>(function ViewerCanvas(props, ref) {
  const { evidenceId, frame, recipe, compare, interp, tool, onToolChange, video, playing, onState, onHover, boxes } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ scale: 1, x0: 0, y0: 0 });
  const sizeRef = useRef({ w: 0, h: 0 });
  const dirty = useRef(true);
  const fittedFor = useRef("");
  const dividerRef = useRef(0.5);
  const dragRef = useRef<Drag | null>(null);
  const tilesRef = useRef<Map<string, { key: string; bmp: ImageBitmap }>>(new Map());
  const tileTimer = useRef<number | null>(null);
  const sampler = useRef<{ url: string; ctx: OffscreenCanvasRenderingContext2D } | null>(null);
  const [, setTick] = useState(0);

  const urlA = renderUrl(evidenceId, [], frame);
  const urlB = recipe.length ? renderUrl(evidenceId, recipe, frame) : null;
  const A = useBitmap(urlA);
  const B = useBitmap(urlB);
  const main = urlB ? B.loaded : A.loaded;
  const sameSize = !!(A.loaded && B.loaded && A.loaded.bmp.width === B.loaded.bmp.width && A.loaded.bmp.height === B.loaded.bmp.height);
  const showCompare = compare && !!urlB && sameSize && !playing;
  const dims = playing && video ? { w: video.videoWidth, h: video.videoHeight } : main ? { w: main.bmp.width, h: main.bmp.height } : null;

  // keep the latest values reachable from the animation loop without re-subscribing
  const live = useRef({ main, A: A.loaded, B: B.loaded, showCompare, interp, tool, video, playing, dims, urlA, urlB, frame, recipe, boxes });
  live.current = { main, A: A.loaded, B: B.loaded, showCompare, interp, tool, video, playing, dims, urlA, urlB, frame, recipe, boxes };

  const publish = useCallback(() => {
    const d = live.current.dims;
    onState({
      view: { ...viewRef.current },
      width: d?.w ?? 0,
      height: d?.h ?? 0,
      loading: A.loading || B.loading,
      error: (urlB ? B.error : null) ?? A.error,
      report: urlB ? (B.loaded?.url === urlB ? B.loaded.report : null) : null,
    });
  }, [onState, A.loading, B.loading, A.error, B.error, B.loaded, urlB]);

  useEffect(() => {
    publish();
  }, [publish]);

  const setView = useCallback(
    (v: View) => {
      const d = live.current.dims;
      viewRef.current = d ? constrain(v, d.w, d.h, sizeRef.current.w, sizeRef.current.h) : v;
      dirty.current = true;
      publish();
    },
    [publish],
  );

  const doFit = useCallback(() => {
    const d = live.current.dims;
    if (d && sizeRef.current.w) setView(fit(d.w, d.h, sizeRef.current.w, sizeRef.current.h));
  }, [setView]);

  useImperativeHandle(ref, () => ({
    fit: doFit,
    zoomTo: (s: number) => setView(zoomTo(viewRef.current, s, sizeRef.current.w, sizeRef.current.h)),
    zoomBy: (f: number) => setView(zoomAt(viewRef.current, f, sizeRef.current.w / 2, sizeRef.current.h / 2)),
  }), [doFit, setView]);

  // fit when the displayed size changes (new item, crop / rotate / perspective step)
  useEffect(() => {
    if (!dims) return;
    const key = `${evidenceId}|${dims.w}x${dims.h}`;
    if (fittedFor.current !== key) {
      fittedFor.current = key;
      doFit();
    }
    dirty.current = true;
  }, [dims?.w, dims?.h, evidenceId, doFit]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    dirty.current = true;
  }, [main, A.loaded, B.loaded, showCompare, interp, tool, playing, boxes]);

  // canvas size follows the window
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const prev = sizeRef.current;
      sizeRef.current = { w: r.width, h: r.height };
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      if (prev.w && live.current.dims) {
        // keep the centre where it was
        const v = viewRef.current;
        const cx = v.x0 + prev.w / 2 / v.scale;
        const cy = v.y0 + prev.h / 2 / v.scale;
        setView({ scale: v.scale, x0: cx - r.width / 2 / v.scale, y0: cy - r.height / 2 / v.scale });
      } else if (live.current.dims) doFit();
      dirty.current = true;
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [doFit, setView]);

  /** Exact-interpolation tile from the backend for the current window (bilinear / bicubic / Lanczos). */
  const tileKey = useCallback((layerUrl: string) => {
    const v = viewRef.current;
    const dpr = window.devicePixelRatio || 1;
    const c = canvasRef.current!;
    return `${layerUrl}|${v.x0.toFixed(4)}|${v.y0.toFixed(4)}|${(v.scale * dpr).toFixed(6)}|${c.width}|${c.height}|${live.current.interp}`;
  }, []);

  const requestTiles = useCallback(() => {
    if (tileTimer.current) window.clearTimeout(tileTimer.current);
    tileTimer.current = window.setTimeout(async () => {
      const L = live.current;
      const v = viewRef.current;
      if (L.playing || L.interp === "nearest" || v.scale <= 1 || !canvasRef.current) return;
      const layers = L.showCompare ? [L.urlA, L.urlB!] : [L.urlB ?? L.urlA];
      const dpr = window.devicePixelRatio || 1;
      const c = canvasRef.current;
      for (const layerUrl of layers) {
        const key = tileKey(layerUrl);
        if (tilesRef.current.get(layerUrl)?.key === key) continue;
        const q = new URLSearchParams({ x0: String(v.x0), y0: String(v.y0), scale: String(v.scale * dpr), w: String(c.width), h: String(c.height), interp: L.interp });
        if (L.frame !== null) q.set("frame", String(L.frame));
        const recipe = layerUrl === L.urlA ? [] : L.recipe;
        if (recipe.length) q.set("recipe", JSON.stringify(recipe));
        try {
          const res = await ask(caseUrl(`/api/viewer/${evidenceId}/view?${q}`));
          if (!res.ok) continue;
          const bmp = await createImageBitmap(await res.blob());
          tilesRef.current.set(layerUrl, { key, bmp });
          dirty.current = true;
        } catch {
          /* the smooth canvas preview stays */
        }
      }
    }, 160);
  }, [evidenceId, tileKey]);

  // ---------------------------------------------------------------- drawing
  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d")!;
    const L = live.current;
    const dpr = window.devicePixelRatio || 1;
    const v = viewRef.current;
    const { w: W, h: H } = sizeRef.current;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, c.width, c.height);
    const smooth = !(L.interp === "nearest" && v.scale >= 1);

    const drawLayer = (src: CanvasImageSource, w: number, h: number, layerUrl: string | null) => {
      const t = layerUrl ? tilesRef.current.get(layerUrl) : undefined;
      if (layerUrl && !L.playing && L.interp !== "nearest" && v.scale > 1 && t && t.key === tileKey(layerUrl)) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(t.bmp, 0, 0);
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = smooth;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(src, -v.x0 * v.scale, -v.y0 * v.scale, w * v.scale, h * v.scale);
    };

    if (L.playing && L.video && L.video.readyState >= 2) {
      drawLayer(L.video, L.video.videoWidth, L.video.videoHeight, null);
    } else if (L.showCompare && L.A && L.B) {
      const split = dividerRef.current * W;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, split * dpr, c.height);
      ctx.clip();
      drawLayer(L.A.bmp, L.A.bmp.width, L.A.bmp.height, L.urlA);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(split * dpr, 0, c.width - split * dpr, c.height);
      ctx.clip();
      drawLayer(L.B.bmp, L.B.bmp.width, L.B.bmp.height, L.urlB);
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = ACCENT;
      ctx.fillRect(split - 1, 0, 2, H);
      ctx.beginPath();
      ctx.arc(split, H / 2, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#05201c";
      ctx.font = "600 11px IBM Plex Sans Variable, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⇆", split, H / 2 + 0.5);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = "600 11px IBM Plex Sans Variable, sans-serif";
      label(ctx, tr("Original"), 10, 10);
      label(ctx, tr("Processed"), W - 10, 10, true);
    } else if (L.main) {
      drawLayer(L.main.bmp, L.main.bmp.width, L.main.bmp.height, L.urlB ?? L.urlA);
    }

    // detection / OCR boxes
    if (L.boxes?.length && !L.playing && !L.showCompare) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawBoxes(ctx, L.boxes, v);
    }
    // tool overlay
    if (L.tool && L.dims && !L.playing) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawTool(ctx, L.tool, v, L.dims.w, L.dims.h, W, H);
    }
    (window as unknown as { __viewer?: unknown }).__viewer = {
      view: { ...v }, width: L.dims?.w ?? 0, height: L.dims?.h ?? 0, compare: L.showCompare, divider: dividerRef.current,
      mainUrl: L.main?.url ?? null, expectedUrl: L.urlB ?? L.urlA, tiles: [...tilesRef.current.values()].map((t) => t.key),
      tileExpected: (L.urlB ?? L.urlA) ? tileKey(L.urlB ?? L.urlA) : null, interp: L.interp, playing: L.playing,
      boxes: L.boxes?.length ?? 0,
    };
  }, [tileKey]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      if (dirty.current || live.current.playing) {
        dirty.current = false;
        draw();
        if (!live.current.playing) requestTiles();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [draw, requestTiles]);

  // ---------------------------------------------------------------- pixel readout
  const sample = useCallback((ix: number, iy: number, sx: number): [number, number, number] | null => {
    const L = live.current;
    if (!L.main || L.playing) return null;
    // in swipe compare, read the layer under the cursor
    const layer = L.showCompare && L.A && sx < dividerRef.current * sizeRef.current.w ? L.A : L.main;
    const bmp = layer.bmp;
    if (ix < 0 || iy < 0 || ix >= bmp.width || iy >= bmp.height) return null;
    if (!sampler.current || sampler.current.url !== layer.url) {
      const oc = new OffscreenCanvas(bmp.width, bmp.height);
      const octx = oc.getContext("2d", { willReadFrequently: true })!;
      octx.drawImage(bmp, 0, 0);
      sampler.current = { url: layer.url, ctx: octx };
    }
    const d = sampler.current.ctx.getImageData(Math.floor(ix), Math.floor(iy), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, []);

  // ---------------------------------------------------------------- pointer handling
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const [sx, sy] = local(e);
    const v = viewRef.current;
    const L = live.current;
    (e.target as Element).setPointerCapture(e.pointerId);
    if (L.showCompare && Math.abs(sx - dividerRef.current * sizeRef.current.w) < 12) {
      dragRef.current = { kind: "divider" };
      return;
    }
    const [ix, iy] = toImage(v, sx, sy);
    const t = L.tool;
    const d = L.dims;
    if (t && d && !L.playing) {
      const fx = ix / d.w;
      const fy = iy / d.h;
      if (t.kind === "crop") {
        const corners: [number, number][] = [[t.x, t.y], [t.x + t.w, t.y], [t.x + t.w, t.y + t.h], [t.x, t.y + t.h]];
        const hit = corners.findIndex(([cx, cy]) => {
          const [px, py] = toScreen(v, cx * d.w, cy * d.h);
          return Math.hypot(px - sx, py - sy) < 10;
        });
        if (hit >= 0) dragRef.current = { kind: "crop-corner", corner: hit, start: t };
        else if (fx >= t.x && fx <= t.x + t.w && fy >= t.y && fy <= t.y + t.h) dragRef.current = { kind: "crop-move", ix: fx, iy: fy, start: t };
        else dragRef.current = { kind: "crop-new", ix: clamp01(fx), iy: clamp01(fy) };
        return;
      }
      if (t.kind === "band") {
        const ty = toScreen(v, 0, t.top * d.h)[1];
        const by = toScreen(v, 0, t.bottom * d.h)[1];
        if (Math.abs(sy - ty) < 8) dragRef.current = { kind: "band-line", which: "top" };
        else if (Math.abs(sy - by) < 8) dragRef.current = { kind: "band-line", which: "bottom" };
        else dragRef.current = { kind: "band-new", iy: clamp01(fy) };
        return;
      }
      if (t.kind === "points") {
        let best = -1;
        let bd = 14;
        t.points.forEach(([px, py], i) => {
          const [qx, qy] = toScreen(v, px * d.w, py * d.h);
          const dist = Math.hypot(qx - sx, qy - sy);
          if (dist < bd) {
            bd = dist;
            best = i;
          }
        });
        if (best >= 0) {
          dragRef.current = { kind: "point", index: best };
          return;
        }
      }
    }
    dragRef.current = { kind: "pan", sx, sy, v: { ...v } };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const [sx, sy] = local(e);
    const v = viewRef.current;
    const L = live.current;
    const [ix, iy] = toImage(v, sx, sy);
    const drag = dragRef.current;
    const d = L.dims;
    if (drag) {
      if (drag.kind === "pan") {
        setView({ scale: drag.v.scale, x0: drag.v.x0 - (sx - drag.sx) / drag.v.scale, y0: drag.v.y0 - (sy - drag.sy) / drag.v.scale });
      } else if (drag.kind === "divider") {
        dividerRef.current = Math.min(1, Math.max(0, sx / sizeRef.current.w));
        dirty.current = true;
        setTick((n) => n + 1);
      } else if (d && L.tool) {
        const fx = clamp01(ix / d.w);
        const fy = clamp01(iy / d.h);
        if (drag.kind === "crop-new") {
          onToolChange(rectTool(drag.ix, drag.iy, fx, fy, roundOf(L.tool, d.w / d.h)));
        } else if (drag.kind === "crop-move") {
          const s = drag.start;
          const nx = Math.min(1 - s.w, Math.max(0, s.x + fx - drag.ix));
          const ny = Math.min(1 - s.h, Math.max(0, s.y + fy - drag.iy));
          onToolChange({ ...s, x: nx, y: ny });
        } else if (drag.kind === "crop-corner") {
          const s = drag.start;
          const opp: [number, number] = [[s.x + s.w, s.y + s.h], [s.x, s.y + s.h], [s.x, s.y], [s.x + s.w, s.y]][drag.corner] as [number, number];
          onToolChange(rectTool(opp[0], opp[1], fx, fy, roundOf(L.tool, d.w / d.h)));
        } else if (drag.kind === "band-line" && L.tool.kind === "band") {
          onToolChange({ ...L.tool, [drag.which]: fy });
        } else if (drag.kind === "band-new") {
          onToolChange({ kind: "band", top: Math.min(drag.iy, fy), bottom: Math.max(drag.iy, fy) });
        } else if (drag.kind === "point" && L.tool.kind === "points") {
          const pts = L.tool.points.map((p) => [...p] as [number, number]);
          pts[drag.index] = [fx, fy];
          onToolChange({ kind: "points", points: pts });
        }
      }
    }
    if (d && ix >= 0 && iy >= 0 && ix < d.w && iy < d.h) onHover({ x: Math.floor(ix), y: Math.floor(iy), rgb: sample(ix, iy, sx) });
    else onHover(null);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    dragRef.current = null;
    try {
      (e.target as Element).releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
  };

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      setView(zoomAt(viewRef.current, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top));
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [setView]);

  const cursor = tool ? "crosshair" : "grab";
  return (
    <div dir="ltr" ref={wrapRef} className="relative min-h-0 flex-1 overflow-hidden bg-bg">
      <canvas
        ref={canvasRef}
        data-testid="viewer-canvas"
        aria-label={tr("Image viewer: drag to pan, mouse wheel to zoom")}
        className="absolute inset-0 touch-none select-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => onHover(null)}
        onDoubleClick={() => !tool && doFit()}
      />
    </div>
  );
});

function clamp01(v: number) {
  return Math.min(1, Math.max(0, v));
}

const roundOf = (t: Tool, ratio: number) => (t.kind === "crop" && t.round ? ratio : 0);

/** `ratio`: width by height of the picture when the box must hold a true circle. */
function rectTool(ax: number, ay: number, bx: number, by: number, ratio = 0): Tool {
  if (ratio) {
    const w = Math.min(Math.abs(bx - ax), Math.abs(by - ay) / ratio);
    bx = ax + Math.sign(bx - ax) * w;
    by = ay + Math.sign(by - ay) * w * ratio;
  }
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  return { kind: "crop", x, y, w: Math.max(0.002, Math.abs(bx - ax)), h: Math.max(0.002, Math.abs(by - ay)) };
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, right = false) {
  const w = ctx.measureText(text).width + 12;
  const lx = right ? x - w : x;
  ctx.fillStyle = "rgba(20,20,20,0.75)";
  ctx.fillRect(lx, y, w, 20);
  ctx.fillStyle = "#e6e9ee";
  ctx.fillText(text, lx + 6, y + 4);
}

function drawTool(ctx: CanvasRenderingContext2D, t: Tool, v: View, iw: number, ih: number, W: number, H: number) {
  const S = (fx: number, fy: number) => toScreen(v, fx * iw, fy * ih);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = ACCENT;
  if (t.kind === "crop") {
    const [x0, y0] = S(t.x, t.y);
    const [x1, y1] = S(t.x + t.w, t.y + t.h);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    const circle = new Path2D();
    circle.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, 0, Math.PI * 2);
    const shade = new Path2D();
    shade.rect(0, 0, W, H);
    if (t.round) shade.addPath(circle);
    else shade.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.fill(shade, "evenodd");
    if (t.round) ctx.stroke(circle);
    else ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = ACCENT;
    for (const [cx, cy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) ctx.fillRect(cx - 4, cy - 4, 8, 8);
    tag(ctx, `${Math.round(t.w * iw)} × ${Math.round(t.h * ih)} px`, x0, y0 - 22);
  } else if (t.kind === "band") {
    const [, ty] = S(0, t.top);
    const [, by] = S(0, t.bottom);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(0, 0, W, Math.max(0, ty));
    ctx.fillRect(0, by, W, Math.max(0, H - by));
    ctx.setLineDash([6, 4]);
    for (const y of [ty, by]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    tag(ctx, tr("Band top"), 8, ty - 22);
    tag(ctx, tr("Band bottom"), 8, by + 4);
  } else {
    const pts = t.points.map(([x, y]) => S(x, y));
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = "rgba(255,77,77,0.12)";
    ctx.fill();
    ctx.stroke();
    const names = ["TL", "TR", "BR", "BL"];
    pts.forEach(([x, y], i) => {
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      tag(ctx, names[i], x + 8, y - 8);
    });
  }
}

function drawBoxes(ctx: CanvasRenderingContext2D, boxes: OverlayBox[], v: View) {
  ctx.lineWidth = 2;
  for (const b of boxes) {
    const [x0, y0] = toScreen(v, b.x, b.y);
    const [x1, y1] = toScreen(v, b.x + b.w, b.y + b.h);
    ctx.strokeStyle = b.hit ? "#facc15" : "rgba(255,77,77,0.9)";
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    if (b.label) tag(ctx, b.label, x0, y0 >= 20 ? y0 - 19 : y0 + 2, b.hit ? "#facc15" : ACCENT);
  }
}

function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string = ACCENT) {
  ctx.font = "600 11px IBM Plex Sans Variable, sans-serif";
  ctx.textBaseline = "top";
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = "rgba(20,20,20,0.8)";
  ctx.fillRect(x, y, w, 18);
  ctx.fillStyle = color;
  ctx.fillText(text, x + 5, y + 3);
}
