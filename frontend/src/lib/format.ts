import { count, countNoun } from "@/lib/i18n";

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function shortHash(h: string, n = 12): string {
  return h.length > n ? `${h.slice(0, n)}…` : h;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return count(n, one, many);
}

/** Only the word, for a number that is shown on its own. */
export function noun(n: number, one: string, many = `${one}s`): string {
  return countNoun(n, one, many);
}

/** 3725.4 → "01:02:05" (or "01:02:05.400" with ms). */
export function formatDuration(seconds: number | null | undefined, ms = false): string {
  if (seconds == null || Number.isNaN(seconds)) return "—";
  const totalMs = Math.round(Math.max(0, seconds) * (ms ? 1000 : 1)) * (ms ? 1 : 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = `${pad(h)}:${pad(m)}:${pad(s)}`;
  return ms ? `${base}.${String(totalMs % 1000).padStart(3, "0")}` : base;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
