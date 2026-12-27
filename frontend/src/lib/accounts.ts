import { useQuery } from "@tanstack/react-query";
import { get, type AccountRow, type ExamSession } from "./api";
import { tr } from "@/lib/i18n";

export const PLATFORMS: { value: string; label: string }[] = [
  { value: "facebook", label: tr("Facebook") },
  { value: "instagram", label: tr("Instagram") },
  { value: "tiktok", label: tr("TikTok") },
  { value: "x", label: tr("X (Twitter)") },
  { value: "youtube", label: tr("YouTube") },
  { value: "telegram", label: tr("Telegram") },
  { value: "snapchat", label: tr("Snapchat") },
  { value: "other", label: tr("Other") },
];

export const platformLabel = (p: string) => PLATFORMS.find((x) => x.value === p)?.label ?? p;

export const SOURCE_LABEL: Record<string, string> = {
  file: tr("Imported file"),
  fb_export: tr("Facebook export"),
  ig_export: tr("Instagram export"),
  tiktok_export: tr("TikTok export"),
  url_capture: tr("URL capture"),
  ytdlp: tr("Downloaded video"),
  made_3d: tr("Made as a 3D model"),
  wide_picture: tr("Joined wide picture"),
  file_tail: tr("Found behind another file"),
  manual: tr("Manual entry"),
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
