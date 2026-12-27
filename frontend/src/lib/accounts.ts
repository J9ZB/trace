import { useQuery } from "@tanstack/react-query";
import { get, type AccountRow, type ExamSession } from "./api";

export const PLATFORMS: { value: string; label: string }[] = [
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
  { value: "tiktok", label: "TikTok" },
  { value: "x", label: "X (Twitter)" },
  { value: "youtube", label: "YouTube" },
  { value: "telegram", label: "Telegram" },
  { value: "snapchat", label: "Snapchat" },
  { value: "other", label: "Other" },
];

export const platformLabel = (p: string) => PLATFORMS.find((x) => x.value === p)?.label ?? p;

export const SOURCE_LABEL: Record<string, string> = {
  file: "Imported file",
  fb_export: "Facebook export",
  ig_export: "Instagram export",
  tiktok_export: "TikTok export",
  url_capture: "URL capture",
  ytdlp: "yt-dlp download",
  made_3d: "Made with the 3D maker",
  wide_picture: "Joined wide picture",
  file_tail: "Found behind another file",
  manual: "Manual entry",
};

export function useAccounts(enabled = true) {
  return useQuery({ queryKey: ["accounts"], queryFn: () => get<AccountRow[]>("/api/accounts"), enabled });
}

export const accountLabel = (a: { platform: string; handle: string; display_name?: string }) =>
  `${platformLabel(a.platform)} · @${a.handle}${a.display_name ? ` (${a.display_name})` : ""}`;

export type SessionState = { active: ExamSession | null; history: ExamSession[] };

export function useExamSession(enabled = true) {
  return useQuery({ queryKey: ["session"], queryFn: () => get<SessionState>("/api/session"), enabled });
}
