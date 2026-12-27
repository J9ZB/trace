import { tr } from "@/lib/i18n";

/** What is still missing before a wide picture can be made; empty when it can. */
export function wideProblem(video: boolean, pictures: number, from: string, to: string, length: number | null): string {
  if (!video) return pictures < 2 ? tr("Add at least one more picture of the same scene.") : "";
  const [a, b] = [Number(from || 0), to ? Number(to) : length ?? Infinity];
  if (Number.isNaN(a) || Number.isNaN(b) || a < 0) return tr("Type the seconds as numbers.");
  if (length !== null && a >= length) return tr("The start is behind the end of the video.");
  return b <= a ? tr("The end has to come after the start.") : "";
}
