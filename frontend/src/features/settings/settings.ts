import { useQuery, useQueryClient } from "@tanstack/react-query";
import { get, put, type ToolStatus } from "@/lib/api";
import { tr } from "@/lib/i18n";

export interface AppSettings {
  cases_root: string;
  examiner_name: string;
  language: "en" | "ar";
  project_timezone: string;
  tool_paths: Record<string, string>;
  phash_threshold: number;
  ocr_languages: string[];
  yolo_model: string;
  yolo_confidence: number;
  scan_every_seconds: number;
  scan_max_frames: number;
  auto_scan: boolean;
  mains_hz: 0 | 50 | 60;
  welcome_done: boolean;
  tile_cache_mb: number;
}

export interface SettingsData {
  values: AppSettings;
  languages: string[];
  models: string[];
  pc_timezone: string;
  default_cases_root: string;
}

export const useSettings = () => useQuery({ queryKey: ["settings"], queryFn: () => get<SettingsData>("/api/system/settings") });

/** Saves only what is given. Throws when the server refuses a value. */
export function useSaveSettings() {
  const qc = useQueryClient();
  return async (change: Partial<AppSettings>) => {
    qc.setQueryData(["settings"], await put<SettingsData>("/api/system/settings", change));
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "settings" });
  };
}

export interface Prereqs { items: ToolStatus[]; all_ok: boolean }
export const usePrereqs = (enabled = true) => useQuery({ queryKey: ["prereqs"], queryFn: () => get<Prereqs>("/api/system/prereqs"), staleTime: 60_000, enabled });

/** What a missing helper means for you. */
export const WITHOUT: Record<string, { name: string; without: string }> = {
  python: { name: tr("Python"), without: tr("Trace cannot run.") },
  ffmpeg: { name: tr("FFmpeg"), without: tr("Videos and sound cannot be opened.") },
  ffprobe: { name: tr("FFprobe"), without: tr("Length and format of videos stay unknown. It comes with FFmpeg.") },
  exiftool: { name: tr("ExifTool"), without: tr("Times, places and cameras inside photos are not read.") },
  tesseract: { name: tr("Tesseract"), without: tr("Text in pictures cannot be read or searched.") },
  "playwright-chromium": { name: tr("Chromium"), without: tr("Web pages cannot be saved and reports have no PDF.") },
  "yt-dlp": { name: "yt-dlp", without: tr("Videos on web pages are not saved along with the page.") },
};
