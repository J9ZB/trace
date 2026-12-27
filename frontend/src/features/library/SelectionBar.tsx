import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, Images, Loader2, Network, Pin, ScanSearch, X } from "lucide-react";
import { useBoard } from "@/features/board/store";
import { addPin, refreshPins, usePins } from "@/features/pinned/pins";
import { post, project, type Job, type LibraryItem } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useCurrentCase } from "@/lib/queries";
import { toast, useJobs, useUi } from "@/lib/stores";
import { tr, tx } from "@/lib/i18n";

const visual = (i: LibraryItem) => i.kind === "image" || i.kind === "video";
/** What the comparison shows of a file: a video starts at its first frame. */
const shotOf = (i: LibraryItem) => ({ id: i.id, frame: i.kind === "video" ? 0 : null });

/** What can be done with several files at once. */
export function SelectionBar({ items, shown, onAll, onClear }: { items: LibraryItem[]; shown: number; onAll: () => void; onClear: () => void }) {
  const qc = useQueryClient();
  const { data: kase } = useCurrentCase();
  const pins = usePins();
  const setCompare = useUi((s) => s.setCompare);
  const [busy, setBusy] = useState<{ what: string; n: number } | null>(null);
  const seen = items.filter(visual);

  /** One after the other. One that fails is reported and the rest goes on. */
  const each = async (what: string, list: LibraryItem[], fn: (i: LibraryItem) => Promise<unknown>, done: (n: number) => string) => {
    const tag = project.tag;
    let ok = 0;
    let failed: [string, unknown] | null = null;
    for (const [n, i] of list.entries()) {
      if (project.tag !== tag) return;
      setBusy({ what, n });
      try {
        await fn(i);
        ok++;
      } catch (e) {
        failed ??= [i.original_name, e];
      }
    }
    setBusy(null);
    if (ok) toast.success(done(ok));
    if (failed) toast.error(tr("{0} left out", plural(list.length - ok, "file")), `${failed[0]}: ${errorMessage(failed[1])}`);
  };
  const pin = async () => {
    const has = new Set(pins.data?.pins.filter((p) => p.kind === "evidence" && p.frame === null).map((p) => p.ref_id));
    const fresh = items.filter((i) => !has.has(i.id));
    if (!fresh.length) return toast.info(tr("Already pinned"));
    await each("pin", fresh, (i) => addPin("evidence", i.id), (n) => tr("{0} pinned", plural(n, "file")));
    await refreshPins(qc);
  };
  const board = () => each("board", items, (i) => useBoard.getState().send(kase!.path, i.kind === "model3d" ? "model" : "media", i.id, {}), (n) => tr("{0} added to the board", plural(n, "file")));
  const scan = async (what: "texts" | "objects") => {
    setBusy({ what, n: 0 });
    try {
      useJobs.getState().upsert(await post<Job>(`/api/${what}/run`, { force: true, evidence_ids: seen.map((i) => i.id) }));
      toast.info(what === "texts" ? tr("Reading text in {0}", plural(seen.length, "file")) : tr("Finding objects in {0}", plural(seen.length, "file")), tr("Progress is shown in the bar below."));
    } catch (e) {
      toast.error(what === "texts" ? tr("Could not start reading text") : tr("Could not start finding objects"), errorMessage(e));
    }
    setBusy(null);
  };
  const face = (what: string, icon: React.ReactNode, label: string) => (busy?.what === what ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {items.length > 1 && busy.n > 0 ? tr("{0} of {1}", busy.n + 1, items.length) : label}</> : <>{icon} {label}</>);
  const none = seen.length ? undefined : tr("Only for pictures and videos");

  return (
    <div className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-3 py-2 shadow-xl shadow-black/50" role="toolbar" aria-label={tr("Selected files")} data-testid="selection-bar">
      <span className="me-2 text-[13px] font-medium" aria-live="polite">{tx("{0} selected", plural(items.length, "file"))}</span>
      <button className="btn btn-sm" disabled={!!busy || !pins.data} onClick={() => void pin()}>{face("pin", <Pin className="h-3.5 w-3.5" />, tr("Pin"))}</button>
      <button className="btn btn-sm" disabled={!!busy || !kase} onClick={() => void board()}>{face("board", <Network className="h-3.5 w-3.5" />, tr("Send to board"))}</button>
      <button className="btn btn-sm" disabled={!!busy || !seen.length} title={none} onClick={() => void scan("texts")}>{face("texts", <FileText className="h-3.5 w-3.5" />, tr("Read text"))}</button>
      <button className="btn btn-sm" disabled={!!busy || !seen.length} title={none} onClick={() => void scan("objects")}>{face("objects", <ScanSearch className="h-3.5 w-3.5" />, tr("Find objects"))}</button>
      {items.length === 2 && seen.length === 2 && <button className="btn btn-sm" disabled={!!busy} onClick={() => setCompare({ a: shotOf(seen[0]), b: shotOf(seen[1]) })}><Images className="h-3.5 w-3.5" /> {tr("Compare")}</button>}
      <span className="mx-1 h-5 w-px bg-line-strong" aria-hidden />
      {shown > items.length && <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={onAll}>{tx("Select all {0} shown", shown)}</button>}
      <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={onClear}><X className="h-3.5 w-3.5" /> {tr("Clear selection")}</button>
    </div>
  );
}
