import { tr } from "@/lib/i18n";

/** Frequency scales and axis maths. The formulas match backend/app/services/audio_dsp.py. */

export type FreqScale = "linear" | "log" | "mel" | "bark";
export const LOG_MIN_HZ = 20;

export interface View {
  t0: number;
  t1: number;
  f0: number;
  f1: number;
}

export function toScale(f: number, s: FreqScale): number {
  if (s === "log") return Math.log10(Math.max(f, LOG_MIN_HZ));
  if (s === "mel") return 2595 * Math.log10(1 + f / 700);
  if (s === "bark") return (26.81 * f) / (1960 + f) - 0.53;
  return f;
}

export function fromScale(v: number, s: FreqScale): number {
  if (s === "log") return 10 ** v;
  if (s === "mel") return 700 * (10 ** (v / 2595) - 1);
  if (s === "bark") return (1960 * (v + 0.53)) / (26.28 - v);
  return v;
}

/** 0 (lowest frequency in view) … 1 (highest). */
export function freqToUnit(f: number, v: View, s: FreqScale): number {
  const a = toScale(v.f0, s);
  return (toScale(f, s) - a) / (toScale(v.f1, s) - a);
}

export function unitToFreq(u: number, v: View, s: FreqScale): number {
  const a = toScale(v.f0, s);
  return Math.max(0, fromScale(a + u * (toScale(v.f1, s) - a), s));
}

export function niceTicks(a: number, b: number, count: number): number[] {
  const raw = (b - a) / Math.max(1, count);
  if (!(raw > 0)) return [];
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999) ?? 10 * mag;
  const out: number[] = [];
  for (let i = Math.ceil(a / step - 1e-9); i <= Math.floor(b / step + 1e-9); i++) out.push(i * step);
  return out;
}

/** Ticks spaced for reading on the chosen scale: round values, never closer than `gap` (share of the axis). */
export function freqTicks(v: View, s: FreqScale, count: number): number[] {
  if (s === "linear") return niceTicks(v.f0, v.f1, count);
  const out: number[] = [];
  const all = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 7000, 10000, 15000, 20000, 30000, 50000, 90000].filter((f) => f >= v.f0 && f <= v.f1);
  const ticks = all.length >= 3 ? all : niceTicks(v.f0, v.f1, count);
  for (const f of ticks) if (!out.length || freqToUnit(f, v, s) - freqToUnit(out[out.length - 1], v, s) >= 1 / (count * 1.4)) out.push(f);
  return out;
}

/** Move and stretch a range but keep it inside [lo, hi] and no shorter than `min`. */
export function clampRange(a: number, b: number, lo: number, hi: number, min: number): [number, number] {
  const len = Math.min(hi - lo, Math.max(min, b - a));
  const mid = (a + b) / 2;
  let x = b - a < min ? mid - len / 2 : a;
  x = Math.min(Math.max(x, lo), hi - len);
  return [x, x + len];
}

/** Zoom by `k` (below 1 = closer) around `at`. */
export function zoomRange(a: number, b: number, at: number, k: number, lo: number, hi: number, min: number): [number, number] {
  return clampRange(at - (at - a) * k, at + (b - at) * k, lo, hi, min);
}

export function zoomFreq(v: View, at: number, k: number, max: number, s: FreqScale): [number, number] {
  const lo = toScale(0, s);
  const hi = toScale(max, s);
  const [a, b] = zoomRange(toScale(v.f0, s), toScale(v.f1, s), toScale(at, s), k, lo, hi, (hi - lo) / 400);
  return [a <= lo ? 0 : fromScale(a, s), b >= hi ? max : fromScale(b, s)];
}

/** "+0.12", "-0.12", and "0.00" for anything that rounds to nothing */
export const signed = (v: number, digits = 2) => {
  const s = v.toFixed(digits);
  return Number(s) === 0 ? s.replace("-", "") : v > 0 ? `+${s}` : s;
};
export const fmtHz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(f < 10000 ? 3 : 2)} kHz` : tr("{0} Hz", +f.toFixed(f < 100 ? 2 : 1)));

/** Seconds as m:ss with as many decimals as `step` needs. */
export function fmtTime(t: number, step = 0.001): string {
  const digits = Math.min(4, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  const neg = t < 0 ? "-" : "";
  const x = Number(Math.abs(t).toFixed(digits));
  const h = Math.floor(x / 3600);
  const m = Math.floor((x % 3600) / 60);
  const s = (x % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, "0");
  return h ? `${neg}${h}:${String(m).padStart(2, "0")}:${s}` : `${neg}${m}:${s}`;
}
