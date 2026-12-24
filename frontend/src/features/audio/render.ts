/** Pixels and hit tests for the spectrogram. Pure functions, so they can be tested without a canvas. */
import type { Annotation, Matrix } from "./types";
import { rowOf } from "./types";

/** RGBA, top row = highest frequency. Transparent where there is no sound. */
export function paint(m: Matrix, lut: number[][], lo: number, hi: number): Uint8ClampedArray {
  const { data, rows, cols } = m;
  const out = new Uint8ClampedArray(rows * cols * 4);
  const flat = Uint8Array.from(lut.flat());
  const k = 255 / (hi - lo);
  for (let r = 0; r < rows; r++) {
    let o = (rows - 1 - r) * cols * 4;
    for (let i = r * cols, e = i + cols; i < e; i++, o += 4) {
      const v = data[i];
      if (v !== v) continue;
      const c = Math.round(Math.min(255, Math.max(0, (v - lo) * k))) * 3;
      out[o] = flat[c];
      out[o + 1] = flat[c + 1];
      out[o + 2] = flat[c + 2];
      out[o + 3] = 255;
    }
  }
  return out;
}

const same = (a: Matrix, b: Matrix) => a.rows === b.rows && a.cols === b.cols;

/** A minus B in dB: orange where A is louder, blue where B is louder, dark where they agree. */
export function paintDifference(a: Matrix, b: Matrix, range: number, floor: number): Uint8ClampedArray | null {
  if (!same(a, b)) return null;
  const out = new Uint8ClampedArray(a.data.length * 4);
  for (let r = 0; r < a.rows; r++)
    for (let c = 0; c < a.cols; c++) {
      const i = r * a.cols + c;
      const o = ((a.rows - 1 - r) * a.cols + c) * 4;
      const x = a.data[i];
      const y = b.data[i];
      if (x !== x || y !== y) continue;
      // below the floor both are noise; comparing them would only show noise
      const d = (Math.max(x, floor) - Math.max(y, floor)) / range;
      const u = Math.min(1, Math.abs(d));
      out[o] = 34 + u * (d > 0 ? 221 : 22);
      out[o + 1] = 36 + u * (d > 0 ? 122 : 128);
      out[o + 2] = 42 + u * (d > 0 ? 0 : 213);
      out[o + 3] = 255;
    }
  return out;
}

/** A in orange and B in blue on top of each other; where both are loud the picture turns white. */
export function paintOverlay(a: Matrix, b: Matrix, lo: number, hi: number): Uint8ClampedArray | null {
  if (!same(a, b)) return null;
  const out = new Uint8ClampedArray(a.data.length * 4);
  const k = 1 / (hi - lo);
  for (let r = 0; r < a.rows; r++)
    for (let c = 0; c < a.cols; c++) {
      const i = r * a.cols + c;
      const o = ((a.rows - 1 - r) * a.cols + c) * 4;
      const x = a.data[i];
      const y = b.data[i];
      if (x !== x && y !== y) continue;
      const u = x === x ? Math.min(1, Math.max(0, (x - lo) * k)) : 0;
      const v = y === y ? Math.min(1, Math.max(0, (y - lo) * k)) : 0;
      out[o] = 255 * u + 30 * v;
      out[o + 1] = 140 * u + 150 * v;
      out[o + 2] = 30 * u + 255 * v;
      out[o + 3] = 255;
    }
  return out;
}

export function pickLevel(m: Matrix, t: number, f: number): number | null {
  const c = Math.floor(((t - m.view.t0) / (m.view.t1 - m.view.t0)) * m.cols);
  const r = rowOf(m, f);
  if (c < 0 || c >= m.cols || r < 0 || r >= m.rows) return null;
  const v = m.data[r * m.cols + c];
  return v === v ? v : null;
}

function segment(px: number, py: number, [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax;
  const dy = by - ay;
  const u = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - u * dx, py - ay - u * dy);
}

/** Newest drawing within 8 px of a screen point. */
export function hitAnnotation(list: Annotation[], xy: (t: number, f: number) => [number, number], x: number, y: number): Annotation | null {
  for (const a of [...list].reverse()) {
    let p = a.points.map(([t, f]) => xy(t, f));
    if (a.shape === "rect") {
      const [[x0, y0], [x1, y1]] = p;
      p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    }
    const d = p.length === 1 ? Math.hypot(x - p[0][0], y - p[0][1]) : Math.min(...p.slice(1).map((q, i) => segment(x, y, p[i], q)));
    if (d <= 8) return a;
  }
  return null;
}
