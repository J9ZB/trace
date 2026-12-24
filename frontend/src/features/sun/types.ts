export type Question = "day" | "times" | "places";
export type How = "lengths" | "height" | "photo";
export type XY = [number, number];

export interface PathPoint { local: string; azimuth: number; elevation: number }

export interface DayResult {
  utc: string;
  local: string;
  azimuth: number;
  elevation: number;
  shadow_direction: number | null;
  shadow_ratio: number | null;
  rise: string[];
  set: string[];
  highest: PathPoint;
  path: PathPoint[];
  overhead: { lat: number; lon: number };
  warnings: string[];
  method: string;
}

export interface ShadowFacts { height: number | null; low: number | null; high: number | null; sun_direction: number | null; direction_error: number | null }

export interface Span { from: string; to: string; best: string; minutes: number; azimuth: number; elevation: number; morning: boolean }

export interface OneDay {
  kind: "day";
  times: Span[];
  nearest: (PathPoint & { highest: boolean }) | null;
  shadow: ShadowFacts;
  method: string;
  caveats: string[];
}

export interface DayColumn { date: string; spans: [number, number][]; light: [number, number][] }

export interface ManyDays { kind: "days"; days: DayColumn[]; possible: number; shadow: ShadowFacts; method: string; caveats: string[] }

export interface PlacesResult {
  band: GeoJSON.MultiPolygon;
  width_km: number;
  radius_km: number | null;
  overhead: { lat: number; lon: number };
  utc: string;
  shadow: ShadowFacts;
  empty: boolean;
  warnings: string[];
  here?: { fits: boolean; azimuth: number; elevation: number; off_deg: number };
  method: string;
  caveats: string[];
}

export interface PhotoInfo {
  id: number;
  name: string;
  kind: string;
  width: number;
  height: number;
  hints: { fov: number | null; fov_note: string | null; heading: number | null; heading_note: string | null; focal_mm: number | null };
  lat: number | null;
  lon: number | null;
  taken: string | null;
}

export interface Measured {
  sun_height?: number;
  low?: number;
  high?: number;
  relative_direction: number;
  shadow_direction?: number;
  direction_error: number;
  warnings: string[];
  method: string;
}

/** What was marked on a photo. Points are 0..1 of its width and height. */
export interface PhotoMarks {
  evidence_id: number;
  frame: number | null;
  name: string;
  base: XY | null;
  top: XY | null;
  tip: XY | null;
  horizon: [XY, XY] | null;
  fov: string;
  fovError: string;
  heading: string;
  headingError: string;
}

export interface Inputs {
  question: Question;
  lat: number | null;
  lon: number | null;
  date: string;
  range: boolean;
  dateTo: string;
  time: string;
  tz: string;
  /** where the timezone came from; empty when it was typed */
  tzFrom: string;
  how: How;
  object: string;
  shadow: string;
  errorPct: string;
  height: string;
  heightError: string;
  direction: string;
  directionError: string;
  photo: PhotoMarks | null;
}

export interface SavedCheck {
  id: number;
  name: string;
  kind: Question;
  created_at: string;
  inputs: CheckBody;
  result: { times?: Span[]; azimuth?: number; elevation?: number; width_km?: number; possible?: number };
}

export interface ShadowBody {
  object?: number | null;
  shadow?: number | null;
  error_pct?: number | null;
  sun_height?: number | null;
  low?: number | null;
  high?: number | null;
  height_error?: number | null;
  shadow_direction?: number | null;
  direction_error?: number | null;
}

export interface PhotoBody {
  evidence_id: number;
  frame: number | null;
  fov: number;
  fov_error_pct: number;
  base: XY;
  top: XY | null;
  tip: XY;
  horizon: [XY, XY] | null;
  heading: number | null;
  heading_error: number;
  name?: string;
}

export interface CheckBody {
  lat: number | null;
  lon: number | null;
  date: string;
  date_to: string | null;
  time: string;
  tz: string;
  shadow: ShadowBody | null;
  photo: PhotoBody | null;
}
