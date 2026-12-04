import { post, uploadWithProgress } from "./api";
import type { PickedFile } from "@/features/collect/collectFiles";

export interface UploadProgress {
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
}

/** Upload files (with their relative paths) into a new staging batch; returns the batch id.
 *  On failure or abort the batch is deleted on the server. */
export async function uploadBatch(picked: PickedFile[], onProgress: (p: UploadProgress) => void, signal?: AbortSignal): Promise<string> {
  const totalBytes = picked.reduce((a, p) => a + p.file.size, 0);
  const batch = (await post<{ batch_id: string }>("/api/evidence/uploads")).batch_id;
  try {
    let sent = 0;
    for (let i = 0; i < picked.length; i++) {
      const p = picked[i];
      onProgress({ done: i, total: picked.length, bytes: sent, totalBytes });
      const form = new FormData();
      form.append("file", p.file, p.file.name);
      form.append("relative_path", p.relativePath);
      form.append("last_modified", String(p.file.lastModified));
      await uploadWithProgress(
        `/api/evidence/uploads/${batch}/files`,
        form,
        (loaded) => onProgress({ done: i, total: picked.length, bytes: sent + loaded, totalBytes }),
        signal,
      );
      sent += p.file.size;
    }
    onProgress({ done: picked.length, total: picked.length, bytes: totalBytes, totalBytes });
    return batch;
  } catch (e) {
    void fetch(`/api/evidence/uploads/${batch}`, { method: "DELETE" });
    throw e;
  }
}
