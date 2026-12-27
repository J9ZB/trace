import { settleBoard } from "@/features/board/store";
import { writes } from "./api";
import { toast } from "./stores";
import { tr } from "@/lib/i18n";

/** Saves what is still being typed or on its way. False: something could not be saved. */
export async function saveAll(limit = 10_000): Promise<boolean> {
  const failed = writes.failed;
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur(); // many fields save when they are left
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const end = Date.now() + limit;
  await wait(50);
  const board = await settleBoard();
  while (writes.open > 0 && Date.now() < end) await wait(50);
  return board && writes.open === 0 && writes.failed === failed;
}

let state: "" | "saving" | "saved" | "failed" = "";

/** The program's window asks this again and again before it closes (desktop.py), until it is no longer "saving". */
export function leave(): string {
  const now = state;
  if (now === "saved" || now === "failed") state = ""; // when the user stays, the next try starts anew
  if (now === "") {
    state = "saving";
    void saveAll().then((ok) => (state = ok ? "saved" : "failed"), () => (state = "failed"));
    return "saving";
  }
  return now;
}

declare global {
  interface Window { traceLeave?: () => string; traceSaved?: (path: string) => void }
}
window.traceLeave = leave;
/** The program's window calls this when a file has been downloaded. No path: it did not work. */
window.traceSaved = (path) => {
  const cut = path.lastIndexOf("\\");
  if (path) toast.success(tr("Saved {0}", path.slice(cut + 1)), tr("It is in {0}", path.slice(0, cut)));
  else toast.error(tr("The file could not be saved"), tr("Check that there is free space on the disk, then try again."));
};
