import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, ask, get, post, type Job } from "@/lib/api";
import { waitForJob } from "@/lib/ws";
import { toScale, type FreqScale, type View } from "./scale";
import { caseUrl } from "@/lib/caseSwitch";
import { tr } from "@/lib/i18n";

export type Channel = "mono" | "left" | "right" | "mid" | "side";
export type Shape = "line" | "free" | "rect" | "note" | "measure";
export type Step = { op: string } & Record<string, number | string>;

export interface AudioItem {
  id: number;
  name: string;
  kind: "audio" | "video";
  sha256: string;
  size: number;
  duration: number | null;
  sample_rate: number | null;
  channels: number | null;
  codec: string | null;
}

export interface OpSchema {
  op: string;
  label: string;
  params: { name: string; label: string; unit: string; default: number; min: number; max: number }[];
}

export interface Schema {
  edits: OpSchema[];
  windows: string[];
  window_sizes: number[];
  scales: FreqScale[];
  channels: Channel[];
  analyses: Record<string, string>;
  colormaps: Record<string, number[][]>;
  tool_versions: Record<string, string>;
}

export interface SoundInfo {
  key: string;
  duration: number;
  sample_rate: number;
  channels: number;
  samples: number;
  dtype: string;
  recipe: Step[];
  codec: string | null;
  sample_fmt: string | null;
  streams: number;
  bits: number | null;
  bit_rate: number | null;
  warning: string | null;
  layout: string | null;
  start_offset: number | null;
  evidence_sha256: string;
}

export interface Annotation {
  id: number;
  shape: Shape;
  t_start: number;
  t_end: number;
  f_low: number;
  f_high: number;
  points: [number, number][];
  label: string;
  color: string;
}

export interface Matrix {
  /** rows × cols, low to high frequency, dBFS; NaN where there is no sound */
  data: Float32Array;
  rows: number;
  cols: number;
  view: View;
  scale: FreqScale;
  meta?: { overlap_used: number; bin_hz: number; frames: number; frame_ms: number; hop: number };
}

export interface Settings {
  win: number;
  window: string;
  overlap: number;
  scale: FreqScale;
  clean: boolean;
  sharpen: boolean;
  hires: boolean;
}

export interface Peak {
  freq: number;
  db: number;
  prominence: number;
}

export interface Spectrum {
  bin_hz: number;
  db: number[];
  peaks: Peak[];
}

export interface Exported {
  name: string;
  sha256: string;
  size: number;
  url: string;
  samples_over_full_scale?: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Result {
  id: number;
  kind: string;
  title: string;
  channel: Channel;
  recipe: Step[];
  settings: Record<string, string | number>;
  result: Record<string, any>;
  created_at: string;
}

interface Prepared {
  ready: boolean;
  job: Job | null;
  sound: SoundInfo | null;
}

/** Keep the old picture only while it still shows the same sound; never another file's. */
type Prev = { queryKey: readonly unknown[] } | undefined;
function sameSound<T>(prev: T | undefined, q: Prev, key: unknown): T | undefined {
  return q?.queryKey[1] === key ? prev : undefined;
}

/** Decode a sound and apply edits, waiting for the backend. */
export async function prepareSound(id: number, recipe: Step[], onJob: (jobId: string | null) => void): Promise<SoundInfo> {
  const ask = () => post<Prepared>(`/api/audio/${id}/prepare`, { recipe });
  try {
    let r = await ask();
    for (let i = 0; i < 3 && !r.sound && r.job; i++) {
      onJob(r.job.id);
      const job = await waitForJob(r.job.id);
      if (job.status !== "done") throw new Error(job.error || tr("Preparing the sound was cancelled"));
      r = await ask();
    }
    if (!r.sound) throw new Error(tr("The sound could not be prepared"));
    return r.sound;
  } finally {
    onJob(null);
  }
}

/** Decode (and edit) a sound if needed. `jobId` is set while the backend works on it. */
export function usePrepared(id: number | null, recipe: Step[]) {
  const [jobId, setJobId] = useState<string | null>(null);
  const key = JSON.stringify(recipe);
  const q = useQuery<SoundInfo>({
    queryKey: ["audio-sound", id, key],
    enabled: id !== null,
    retry: false,
    placeholderData: (prev, pq) => sameSound(prev, pq, id),
    queryFn: () => prepareSound(id!, recipe, setJobId),
  });
  return { sound: q.data ?? null, error: q.error, jobId: q.isFetching && !q.data ? jobId : null, loading: q.isFetching && !q.data, retry: q.refetch };
}

async function binary(url: string, signal: AbortSignal): Promise<{ data: Float32Array; meta: Record<string, number> }> {
  const res = await ask(caseUrl(url), { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { detail?: string } | null;
    throw new ApiError(res.status, body?.detail ?? res.statusText);
  }
  return { data: new Float32Array(await res.arrayBuffer()), meta: JSON.parse(res.headers.get("X-Trace-Meta") ?? "{}") };
}

export function query(o: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) p.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  return p.toString();
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, set] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => set(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useSpectrogram(id: number | null, sound: SoundInfo | null, channel: Channel, view: View, s: Settings, width: number, height: number) {
  const k = s.hires ? 2 : 1;
  const args = {
    ...view,
    cols: Math.min(4096, Math.max(8, Math.round(width * k))),
    rows: Math.min(2048, Math.max(8, Math.round(height * k))),
    win: s.win,
    window: s.window,
    overlap: s.hires ? 0.95 : s.overlap / 100,
    scale: s.scale,
    channel: sound?.channels === 1 ? "mono" : channel,
    clean: s.clean ? 1 : 0,
    sharpen: s.sharpen,
    recipe: sound?.recipe.length ? sound.recipe : undefined,
  };
  return useQuery<Matrix>({
    queryKey: ["audio-spec", sound?.key, args],
    enabled: !!sound && width > 8 && height > 8,
    placeholderData: (prev, pq) => sameSound(prev, pq, sound?.key),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<Matrix> => {
      const { data, meta } = await binary(`/api/audio/${id}/spectrogram?${query(args)}`, signal);
      return { data, rows: meta.rows, cols: meta.cols, view, scale: s.scale, meta: meta as unknown as Matrix["meta"] };
    },
  });
}

export interface Wave {
  data: Float32Array;
  cols: number;
  t0: number;
  t1: number;
}

export function useWaveform(id: number | null, sound: SoundInfo | null, channel: Channel, t0: number, t1: number, width: number) {
  const cols = Math.min(4096, Math.max(8, Math.round(width)));
  const args = { t0, t1, cols, channel: sound?.channels === 1 ? "mono" : channel, recipe: sound?.recipe.length ? sound.recipe : undefined };
  return useQuery<Wave>({
    queryKey: ["audio-wave", sound?.key, args],
    enabled: !!sound && width > 8 && t1 > t0,
    placeholderData: (prev, pq) => sameSound(prev, pq, sound?.key),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<Wave> => ({ data: (await binary(`/api/audio/${id}/waveform?${query(args)}`, signal)).data, cols, t0, t1 }),
  });
}

export const useSchema = () => useQuery({ queryKey: ["audio-schema"], queryFn: () => get<Schema>("/api/audio/schema"), staleTime: Infinity });

/** Row of a frequency in a matrix (may lie outside). */
export function rowOf(m: Matrix, f: number): number {
  const a = toScale(m.view.f0, m.scale);
  return Math.floor(((toScale(f, m.scale) - a) / (toScale(m.view.f1, m.scale) - a)) * m.rows);
}

