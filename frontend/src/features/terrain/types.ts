import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";

export interface Horizon {
  step_deg: number;
  angle_deg: number[];
  distance_m: number[];
  height_m: number[];
  ground_m: number;
  eye_m: number;
  stats: { max_deg: number; max_azimuth: number; max_compass: string; max_distance_m: number; max_height_m: number; mean_deg: number; min_deg: number; terrain: "flat" | "hilly" | "mountainous" };
  warnings: string[];
  tiles: number;
  zooms: number[];
  tiles_sha256: string;
  source: string;
  attribution: string;
  method: string;
  caveats: string[];
}

export interface Viewpoint {
  id: number;
  label: string;
  name: string;
  lat: number;
  lon: number;
  observer_m: number;
  range_km: number;
  sea_flat: boolean;
  source_evidence_id: number | null;
  computed_at: string | null;
  created_at: string;
  description: string | null;
  horizon: Horizon | null;
}

export interface Photo {
  id: number;
  name: string;
  kind: "image" | "video";
  has_skyline: boolean;
  lat: number | null;
  lon: number | null;
}

export interface Match {
  id: number;
  label: string;
  name: string;
  heading: number;
  pitch: number;
  roll: number;
  rms: number;
  score: number;
  others: { heading: number; pitch: number; roll: number; rms: number }[];
  /** [azimuth, angle] of the drawn skyline as this place would see it */
  photo_line: [number, number][];
  /** [x, y] of the computed horizon in the picture, 0..1 */
  picture_line: [number, number][];
}

export interface Comparison {
  ranking: Match[];
  confidence: "none" | "low" | "medium" | "high";
  why: string[];
  /** horizons that were cut off by their range, and similar */
  warnings: string[];
  relief_deg: number;
  span_deg: number;
  columns: number;
  fov: number;
  heading: number | null;
  tolerance: number;
  method: string;
  caveats: string[];
  created_at: string;
}

export type Trace = (number | null)[];

export interface Skyline {
  evidence_id: number;
  name: string;
  kind: "image" | "video";
  frame: number | null;
  width: number;
  height: number;
  /** set when the stored picture had to be turned */
  turned: string | null;
  columns: number;
  hints: { fov: number | null; fov_note: string | null; heading: number | null; heading_note: string | null; focal_mm: number | null };
  trace: Trace;
  trace_source: "" | "hand" | "auto" | "auto+hand";
  fov_deg: number;
  fov_source: "" | "exif" | "manual";
  heading_deg: number | null;
  tolerance_deg: number;
  result: Comparison | null;
  stale: boolean;
}

export interface Exported {
  name: string;
  sha256: string;
  size: number;
  url: string;
}

export interface GridMeta {
  n: number;
  radius_m: number;
  /** centre and half width in 0..1 web map units */
  x: number;
  y: number;
  half: number;
  zoom: number;
  min: number;
  max: number;
}

export const useViewpoints = () => useQuery({ queryKey: ["terrain-viewpoints"], queryFn: () => get<Viewpoint[]>("/api/terrain/viewpoints") });

/** One colour per place, by its letter, so it is the same on the map, in the chart and in 3D. */
const COLOURS = ["#ffa047", "#93a5ff", "#5fd68b", "#f28ad0", "#f2d94e", "#5cd3de"];
export function colourOf(label: string): string {
  let n = 0;
  for (const c of label) n = n * 26 + c.charCodeAt(0) - 64;
  return COLOURS[(n - 1) % COLOURS.length];
}

export const titleOf = (v: { label: string; name: string }) => (v.name ? `${v.label} · ${v.name}` : v.label);
