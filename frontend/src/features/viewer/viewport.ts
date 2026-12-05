/** Pure viewer maths: fit, zoom around a point, screen <-> image coordinates, frame numbers. No DOM. */

export interface View {
  /** screen (CSS) pixels per image pixel */
  scale: number;
  /** image coordinate at the canvas's left / top edge */
  x0: number;
  y0: number;
}

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 64;

export function fit(imgW: number, imgH: number, boxW: number, boxH: number, pad = 16): View {
  const s = Math.min((boxW - 2 * pad) / imgW, (boxH - 2 * pad) / imgH);
  const scale = clampScale(Number.isFinite(s) && s > 0 ? s : 1);
  return { scale, x0: imgW / 2 - boxW / 2 / scale, y0: imgH / 2 - boxH / 2 / scale };
}

export function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

/** Zoom by ``factor`` keeping the image point under screen point (sx, sy) fixed. */
export function zoomAt(v: View, factor: number, sx: number, sy: number): View {
  const scale = clampScale(v.scale * factor);
  const ix = v.x0 + sx / v.scale;
  const iy = v.y0 + sy / v.scale;
  return { scale, x0: ix - sx / scale, y0: iy - sy / scale };
}

/** Set an absolute scale (e.g. 100 %) around the centre of the box. */
export function zoomTo(v: View, scale: number, boxW: number, boxH: number): View {
  return zoomAt(v, clampScale(scale) / v.scale, boxW / 2, boxH / 2);
}

export function toImage(v: View, sx: number, sy: number): [number, number] {
  return [v.x0 + sx / v.scale, v.y0 + sy / v.scale];
}

export function toScreen(v: View, ix: number, iy: number): [number, number] {
  return [(ix - v.x0) * v.scale, (iy - v.y0) * v.scale];
}

/** Keep at least ``margin`` screen px of the image visible. */
export function constrain(v: View, imgW: number, imgH: number, boxW: number, boxH: number, margin = 40): View {
  const minX0 = margin / v.scale - imgW;
  const maxX0 = (boxW - margin) / v.scale;
  const minY0 = margin / v.scale - imgH;
  const maxY0 = (boxH - margin) / v.scale;
  return { scale: v.scale, x0: Math.min(maxX0, Math.max(minX0, v.x0)), y0: Math.min(maxY0, Math.max(minY0, v.y0)) };
}

/** Frame index (0-based) shown at media time ``t`` seconds. Constant-rate video: n = floor(t * fps). */
export function frameAt(t: number, count: number, fps: number, times?: number[]): number {
  if (count <= 0) return 0;
  if (times && times.length) {
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= t + 1e-6) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  return Math.min(count - 1, Math.max(0, Math.floor(t * fps + 1e-6)));
}

/** Media time to seek to so frame n is on screen: the middle of the frame's display interval. */
export function seekTime(n: number, count: number, fps: number, times?: number[]): number {
  if (times && times.length) {
    const t = times[n] ?? 0;
    const next = times[n + 1] ?? t + 1 / Math.max(fps, 1);
    return (t + next) / 2;
  }
  const i = Math.min(count - 1, Math.max(0, n));
  return (i + 0.5) / fps;
}

export function frameTimeLabel(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(3).padStart(6, "0")}`;
}

/** Evenly spaced frame numbers for the strip. */
export function stripFrames(count: number, n: number): number[] {
  if (count <= 0) return [];
  if (count <= n) return Array.from({ length: count }, (_, i) => i);
  return Array.from({ length: n }, (_, i) => Math.round((i * (count - 1)) / (n - 1)));
}
