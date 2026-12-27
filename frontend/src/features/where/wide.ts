/** What is still missing before a wide picture can be made; empty when it can. */
export function wideProblem(video: boolean, pictures: number, from: string, to: string, length: number | null): string {
  if (!video) return pictures < 2 ? "Add at least one more picture of the same scene." : "";
  const [a, b] = [Number(from || 0), to ? Number(to) : length ?? Infinity];
  if (Number.isNaN(a) || Number.isNaN(b) || a < 0) return "Type the seconds as numbers.";
  if (length !== null && a >= length) return "The start is behind the end of the video.";
  return b <= a ? "The end has to come after the start." : "";
}
