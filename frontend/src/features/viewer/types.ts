/** Types mirroring backend/app/services/enhance.py and app/api/viewer.py. */

export interface ParamSchema {
  name: string;
  label: string;
  kind: "int" | "float" | "choice" | "points" | "bool";
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
  hint?: string;
}

export interface OpSchema {
  op: string;
  label: string;
  group: "adjust" | "geometry" | "forensic";
  description: string;
  params: ParamSchema[];
  indicator: boolean;
  method: string;
}

export interface OpsResponse {
  ops: OpSchema[];
  interpolations: Interp[];
  tool_versions: Record<string, string>;
  max_steps: number;
}

export type Interp = "nearest" | "bilinear" | "bicubic" | "lanczos";

export type StepValues = Record<string, unknown> & { op: string };

/** A step in the editor: the values sent to the backend plus UI-only fields. */
export interface EditorStep {
  uid: number;
  enabled: boolean;
  values: StepValues;
}

export interface StepReport {
  step: number;
  op: string;
  label: string;
  indicator?: boolean;
  method?: string;
  [k: string]: unknown;
}

export interface RenderReport {
  steps: StepReport[];
  width: number;
  height: number;
}

export interface VideoIndex {
  count: number;
  fps: number;
  cfr: boolean;
  start_time: number;
  duration: number;
  width: number;
  height: number;
  codec: string | null;
  rotation: number | null;
  first_time: number;
  times?: number[];
}

export interface DerivedRecord {
  id: number;
  evidence_id: number;
  kind: "version" | "frame";
  label: string;
  recipe: StepValues[];
  report: Partial<RenderReport>;
  frame_index: number | null;
  frame_time: number | null;
  stored_path: string;
  sha256: string;
  md5: string;
  size: number;
  pixel_sha256: string;
  width: number;
  height: number;
  mime: string;
  parent_sha256: string;
  tool_versions: Record<string, string>;
  created_at: string;
  notes: string;
}

export interface ViewerInfo {
  evidence: { id: number; original_name: string; sha256: string; kind: string; mime: string; stored_path: string };
  kind: "image" | "video";
  width: number;
  height: number;
  notes: string[];
  orientation?: number | null;
  video?: VideoIndex;
  derived: DerivedRecord[];
}

export interface VerifyResult {
  derived_id: number;
  ok: boolean;
  file_ok: boolean;
  parent_ok: boolean;
  reproduced: boolean;
  file_sha256?: string;
  file_error?: string;
  pixel_sha256: string;
  tool_versions_now: Record<string, string>;
  tool_versions_recorded: Record<string, string>;
  verified_at: string;
}

/** Phase 5: object detections and OCR results drawn over the viewer image. */
export interface DetectionBox {
  id: number;
  label: string;
  confidence: number;
  x: number;
  y: number;
  w: number;
  h: number;
  frame_index: number | null;
  frame_ms: number | null;
  width: number;
  height: number;
}

export interface OcrWord {
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  conf: number;
  line: number;
  hit?: boolean;
}

export interface OcrResultRecord {
  id: number;
  frame_index: number | null;
  frame_ms: number | null;
  text: string;
  lang: string;
  confidence: number;
  width: number;
  height: number;
  boxes: OcrWord[];
}
