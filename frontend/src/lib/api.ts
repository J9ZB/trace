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

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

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
