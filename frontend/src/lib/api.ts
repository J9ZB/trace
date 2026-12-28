import { tr } from "@/lib/i18n";
import { localise, serverText, toolWords } from "@/lib/serverText";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Which project this window shows. It goes along with every change, and the server refuses it when another project is open.
 * Reads go without it: after a switch everything read before is dropped and read again (see caseSwitch.ts).
 */
export const project = { tag: "" };
/** Changes on their way to the server, and how many of them failed: closing the window waits for them (leave.ts). */
export const writes = { open: 0, failed: 0 };
const PROJECT_HEADER = "X-Trace-Project";
/** The log is a record and a board is saved again as a whole: both keep the words they were written with. */
/** the lists of tools with their settings: every name in them is the server's own */
const TOOLS = /^\/api\/(viewer\/ops|audio\/schema)$/;
const AS_WRITTEN = /^\/api\/(log|board)\b/;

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
    throw new ApiError(res.status, typeof detail === "string" ? serverText(detail) : JSON.stringify(detail));
  }
  return body;
}

/** fetch from Trace's own server. When that is gone the browser only says "Failed to fetch", and that helps nobody. */
export async function ask(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch (e) {
    throw e instanceof TypeError ? new ApiError(0, tr("Trace is closed. Start it again, then try again here.")) : e;
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const headers = new Headers(rest.headers);
  if (project.tag && (rest.method ?? "GET") !== "GET") headers.set(PROJECT_HEADER, project.tag);
  if (json !== undefined) headers.set("Content-Type", "application/json");
  const change = (rest.method ?? "GET") !== "GET";
  if (change) writes.open++;
  try {
    const res = await ask(path, {
      ...rest,
      headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    const body = (await parse(res)) as T;
    return AS_WRITTEN.test(path) ? body : TOOLS.test(path) ? toolWords(body) : localise(body);
  } catch (e) {
    if (change) writes.failed++;
    throw e;
  } finally {
    if (change) writes.open--;
  }
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, json?: unknown) => api<T>(path, { method: "POST", json: json ?? {} });
export const patch = <T>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const put = <T>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });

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
    if (project.tag) xhr.setRequestHeader(PROJECT_HEADER, project.tag);
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(localise(body as T));
      else {
        const detail = body && typeof body === "object" && "detail" in body ? String((body as { detail: unknown }).detail) : xhr.statusText;
        reject(new ApiError(xhr.status, serverText(detail)));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, tr("Trace is closed. Start it again, then try again here.")));
    xhr.onabort = () => reject(new ApiError(0, tr("Upload cancelled")));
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
  profile_url: string;
  notes: string;
  source: string;
  platform_user_id: string;
  created_at: string;
}

export interface AccountRow extends Account {
  post_count: number;
  evidence_count: number;
  capture_count: number;
  current: boolean;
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
  post_count: number;
  current_account_id: number | null;
  current_account: Account | null;
  is_workspace: boolean;
}

export interface CaseSummary {
  path: string;
  name: string;
  description?: string;
  created_at?: string;
  examiner_name?: string;
  evidence_count?: number;
  is_workspace?: boolean;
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
  account_id: number | null;
  post_id: number | null;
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

export interface ScreenMatch {
  confidence: "low" | "medium" | "high";
  why: string[];
  method: string;
  says_so: boolean;
  groups: { maker: string; zoomed: boolean; names: string[]; unsure: string[] }[];
}

export interface EvidenceDetail {
  /** which phone or tablet has a screen of this size; only for pictures that may be screenshots */
  screen: ScreenMatch | null;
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
  account: Account | null;
  posts: EvidencePostLink[];
  capture: { id: number; url: string; final_url: string; title: string; role: string; captured_at: string; http_status: number | null } | null;
}

export interface EvidencePostLink {
  post_id: number;
  platform: string;
  kind: string;
  title: string;
  text: string;
  posted_at_utc: string | null;
  posted_time_source: string;
  post_url: string;
  source: string;
  source_ref: string;
  export_media: {
    uri: string;
    taken_at_utc: string | null;
    uploaded_at_utc: string | null;
    upload_ip: string | null;
    lat: number | null;
    lon: number | null;
    camera: string | null;
    raw: Record<string, unknown>;
  };
}

export interface PostMediaItem {
  id: number;
  evidence_id: number | null;
  position: number;
  uri: string;
  missing: boolean;
  taken_at_utc: string | null;
  uploaded_at_utc: string | null;
  upload_ip: string | null;
  lat: number | null;
  lon: number | null;
  camera: string | null;
  kind: EvidenceKind | null;
  original_name: string;
  has_thumb: boolean;
}

export interface Post {
  id: number;
  account_id: number | null;
  platform: string;
  kind: string;
  post_url: string;
  title: string;
  text: string;
  posted_at_utc: string | null;
  posted_time_source: string;
  posted_time_input: string;
  source: string;
  source_ref: string;
  created_at: string;
  notes: string;
  hashtags: string[];
  mentions: string[];
  links: string[];
  place: { name: string; address?: string; url?: string; lat?: number | null; lon?: number | null } | null;
  account: { id: number; handle: string; display_name: string; platform: string } | null;
  media: PostMediaItem[];
}

export interface PostDetail extends Post {
  raw: Record<string, unknown>;
  audit: AuditEntry[];
}

export interface CaptureRecord {
  id: number;
  url: string;
  final_url: string;
  title: string;
  captured_at: string;
  finished_at: string | null;
  http_status: number | null;
  headers: Record<string, string>;
  redirects: { url: string; status: number | null; location: string | null }[];
  evidence_ids: { png?: number; html?: number; mhtml?: number; json?: number; media?: number[]; info_json?: number[] };
  sha256: Record<string, string | string[]>;
  browser: string;
  media_status: string;
  account_id: number | null;
  post_id: number | null;
  notes: string;
  highlights: { id: number; text: string; note: string; created_at: string }[];
}

export interface CaptureResult {
  capture: CaptureRecord;
  new_evidence_ids: number[];
  media_status: string;
  analysis_job?: string;
}

export interface PlatformImportResult {
  platform: string;
  label: string;
  layout: string;
  source: { name: string; path: string; type: "zip" | "folder"; sha256?: string; size?: number };
  account: { id: number; handle: string; display_name: string; created: boolean };
  counts: {
    posts_found: number;
    posts_new: number;
    posts_existing: number;
    media_listed: number;
    media_files: number;
    media_imported: number;
    media_duplicates: number;
    media_missing: number;
    source_files: number;
    files_skipped: number;
  };
  missing: { uri: string; post_id: number; post_kind: string }[];
  warnings: string[];
  posts: { id: number; kind: string; posted_at_utc: string | null; text: string; title: string; media: number; missing: number }[];
  analysis_job?: string;
}

export interface ExamSession {
  id: number;
  examiner: string;
  started_at: string;
  ended_at: string | null;
  account_id: number | null;
  notes: string;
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
