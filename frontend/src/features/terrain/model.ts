import type { Trace } from "./types";

/**
 * Contour lines by marching squares. `h` holds n×n heights, row by row.
 * Returns x0,y0,x1,y1,level for every small line, in grid cells.
 */
export function contours(h: Float32Array, n: number, step: number): number[] {
  const out: number[] = [];
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const [a, b, d, e] = [h[r * n + c], h[r * n + c + 1], h[(r + 1) * n + c + 1], h[(r + 1) * n + c]];
      const lo = Math.min(a, b, d, e);
      const hi = Math.max(a, b, d, e);
      for (let k = Math.floor(lo / step) + 1; k * step <= hi; k++) {
        const v = k * step;
        const cut: [number, number][] = [];
        const side = (p: number, q: number, x0: number, y0: number, x1: number, y1: number) => {
          if (p < v === q < v) return;
          const t = (v - p) / (q - p);
          cut.push([c + x0 + (x1 - x0) * t, r + y0 + (y1 - y0) * t]);
        };
        side(a, b, 0, 0, 1, 0);
        side(b, d, 1, 0, 1, 1);
        side(d, e, 1, 1, 0, 1);
        side(e, a, 0, 1, 0, 0);
        for (let i = 0; i + 1 < cut.length; i += 2) out.push(...cut[i], ...cut[i + 1], v);
      }
    }
  }
  return out;
}

/** A round contour step that gives about 12 to 25 lines. */
export function contourStep(range: number): number {
  return [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => range / s <= 25) ?? 1000;
}

/** Drawing on the photo: fill every column between two pointer positions. `null` erases. x and y are 0..1. */
export function drawInto(trace: Trace, from: [number, number], to: [number, number], erase: boolean): Trace {
  const n = trace.length;
  const out = trace.slice();
  const col = (x: number) => Math.min(n - 1, Math.max(0, Math.floor(x * n)));
  const [a, b] = [col(from[0]), col(to[0])];
  const dir = b >= a ? 1 : -1;
  for (let c = a; ; c += dir) {
    const t = a === b ? 1 : (c - a) / (b - a);
    out[c] = erase ? null : Math.min(1, Math.max(0, from[1] + (to[1] - from[1]) * t));
    if (c === b) break;
  }
  return out;
}

/** SVG path through the filled columns; a gap starts a new line. */
export function tracePath(trace: Trace, w: number, h: number): string {
  let d = "";
  let pen = false;
  trace.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${(((i + 0.5) / trace.length) * w).toFixed(1)} ${(v * h).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Horizontal field of view of a lens, from its real focal length and the width of the sensor. */
export function fovFromLens(focal: number, sensorWidth: number): number {
  return (2 * Math.atan(sensorWidth / (2 * focal)) * 180) / Math.PI;
}
