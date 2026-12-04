export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const detail =
      body && typeof body === "object" && "detail" in body
        ? (body as { detail: unknown }).detail
        : body || res.statusText;
    throw new ApiError(res.status, typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return body;
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(path, {
    ...rest,
    headers: json !== undefined ? { "Content-Type": "application/json", ...rest.headers } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  return (await parse(res)) as T;
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, json?: unknown) => api<T>(path, { method: "POST", json: json ?? {} });
export const patch = <T>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });

/** Upload with progress (fetch has no upload progress). */
export function uploadWithProgress<T>(
  url: string,
  form: FormData,
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else {
        const detail = body && typeof body === "object" && "detail" in body ? String((body as { detail: unknown }).detail) : xhr.statusText;
        reject(new ApiError(xhr.status, detail));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error"));
    xhr.onabort = () => reject(new ApiError(0, "Upload cancelled"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(form);
  });
}

// ---- types mirroring the backend ---------------------------------------------------

export type EvidenceKind = "image" | "video" | "audio" | "document" | "webcapture" | "model3d" | "other";

export interface Account {
  id: number;
  platform: string;
  handle: string;
  display_name: string;
}

export interface CaseInfo {
  id: number;
  name: string;
  slug: string;
  description: string;
  created_at: string;
  timezone_default: string;
  examiner_name: string;
  path: string;
  evidence_count: number;
  log_count: number;
  evidence_by_kind: Partial<Record<EvidenceKind, number>>;
  evidence_bytes: number;
  accounts: Account[];
}

export interface CaseSummary {
  path: string;
  name: string;
  description?: string;
  created_at?: string;
  examiner_name?: string;
  evidence_count?: number;
  error?: string;
}

export interface CaseList {
  cases_root: string;
  recent: CaseSummary[];
  in_root: CaseSummary[];
  current: string | null;
}

export interface Evidence {
  id: number;
  kind: EvidenceKind;
  original_name: string;
  original_path: string;
  stored_path: string;
  sha256: string;
  md5: string;
  size: number;
  mime: string;
  imported_at: string;
  source: string;
  source_ref: string;
  notes: string;
}

export interface LibraryItem extends Evidence {
  source_mtime: string | null;
  analysed: boolean;
  capture_time_utc: string | null;
  capture_time_weak: boolean;
  gps_lat: number | null;
  gps_lon: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  has_thumb: boolean;
}

export interface MetadataRecord {
  evidence_id: number;
  capture_time_utc: string | null;
  capture_time_source: string | null;
  capture_time_weak: boolean;
  tz_offset: string | null;
  gps_lat: number | null;
  gps_lon: number | null;
  gps_alt: number | null;
  gps_source: string | null;
  make: string | null;
  model: string | null;
  software: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  fps: number | null;
  codec: string | null;
  bitrate: number | null;
  audio_codec: string | null;
  audio_channels: number | null;
  sample_rate: number | null;
  rotation: number | null;
  encoder: string | null;
  keyframes: number | null;
  container: string | null;
  has_exif: boolean | null;
  metadata_stripped: boolean | null;
  jpeg_quality: number | null;
  thumb_mismatch: boolean | null;
  thumb_distance: number | null;
  pixel_sha256: string | null;
  analysed_at: string | null;
  analysis_version: number;
}

export interface EvidenceDetail {
  evidence: Evidence & { source_mtime: string | null };
  metadata:
    | (MetadataRecord & {
        exiftool: Record<string, unknown> | null;
        ffprobe: Record<string, unknown> | null;
        jpeg_qtables: Record<string, number[]> | null;
        errors: string[];
      })
    | null;
  hashes: { frame_index: number; frame_ms: number | null; phash: string; dhash: string; ahash: string }[];
  duplicate_groups: { group_id: number; method: string; threshold: number; distance: number; others: number[] }[];
  audit: AuditEntry[];
  has_thumb: boolean;
}

export type StatRow = MetadataRecord & {
  original_name: string;
  size: number;
  mime: string;
  sha256: string;
  has_gps: boolean;
  errors: string[];
};

export interface AnalysisSummary {
  images: { total: number; analysed: number };
  videos: { total: number; analysed: number };
  audio: number;
  other: number;
  duplicate_groups: number;
  gps_tagged: number;
  video_duration: number;
  date_range: [string, string] | null;
  weak_times: number;
  coverage: Coverage;
  last_analysed_at: string | null;
}

export interface Coverage {
  total: number;
  analysed: number;
  pending: number;
  fraction: number;
  last_analysed_at?: string | null;
  running?: boolean;
}

export type DupMethod = "pixels" | "phash" | "video_keyframes";

export interface DupCluster {
  method: DupMethod;
  threshold: number;
  reference_id: number;
  min_match_fraction?: number;
  members: {
    evidence_id: number;
    distance: number;
    match_fraction?: number | null;
    original_name: string;
    kind: EvidenceKind;
    size: number;
    width: number | null;
    height: number | null;
    duration: number | null;
    capture_time_utc: string | null;
  }[];
}

export interface DupResult {
  threshold: number;
  default_threshold: number;
  clusters: DupCluster[];
  counts: Record<DupMethod, number>;
}

export interface GpsPoint {
  evidence_id: number;
  original_name: string;
  kind: EvidenceKind;
  lat: number;
  lon: number;
  alt: number | null;
  source: string | null;
  capture_time_utc: string | null;
}

export interface AnalysisResult {
  analysed: number;
  requested: number;
  errors: Record<string, string[]>;
  tool_problems: string[];
  duplicate_groups: number;
}

export type JobStatus ="queued" | "running" | "done" | "failed" | "cancelled";

export interface Job<R = unknown> {
  id: string;
  type: string;
  status: JobStatus;
  progress: number;
  message: string;
  created_at: string;
  finished_at: string | null;
  error: string | null;
  result: R | null;
}

export interface ImportReport {
  analysis_job?: string;
  counts: { total: number; imported: number; duplicates: number; skipped: number };
  imported: { id: number; name: string; kind: EvidenceKind; mime: string; size: number; sha256: string; md5: string }[];
  duplicates: { name: string; path: string; sha256: string; existing_id: number }[];
  skipped: { name: string; path: string; reason: string }[];
}

export interface ExportResult {
  archive: string;
  path: string;
  sha256: string;
  md5: string;
  size: number;
  files: number;
  evidence: number;
  audit_chain_ok: boolean;
}

export interface CaseImportResult {
  path: string;
  name: string;
  files_verified: number;
  evidence_verified: number;
  audit_chain_ok: boolean;
  archive_sha256: string;
}

export interface AuditEntry {
  id: number;
  ts_utc: string;
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  details_json: string;
  details: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
}

export interface LogPage {
  total: number;
  items: AuditEntry[];
  actions: string[];
  target_types: string[];
}

export interface VerifyBreak {
  id: number;
  reason: "id_gap" | "prev_hash_mismatch" | "content_modified";
  message: string;
  expected?: string;
  found?: string;
  changed_fields?: Record<string, { logged: unknown; now: unknown }>;
}

export interface VerifyResult {
  ok: boolean;
  count: number;
  last_hash: string;
  first_break_id: number | null;
  breaks: VerifyBreak[];
  verified_at: string;
}

export interface ToolStatus {
  name: string;
  purpose: string;
  needed_from_phase: number;
  install: string;
  path: string | null;
  ok: boolean;
  version: string | null;
  error: string | null;
  languages?: string[];
}
