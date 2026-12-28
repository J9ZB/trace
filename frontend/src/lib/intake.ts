import { create } from "zustand";
import type { PickedFile } from "@/features/collect/collectFiles";
import { ask, post, project, type EvidenceKind, type ImportReport, type Job } from "./api";
import { errorMessage, plural } from "./format";
import { serverText } from "./serverText";
import { toast, useUi } from "./stores";
import { uploadBatch, type UploadProgress } from "./upload";
import { waitForJob } from "./ws";
import { tr } from "@/lib/i18n";

/** One file that went in, or was already there. */
export interface Taken {
  id: number;
  name: string;
  kind: EvidenceKind | null;
  known: boolean;
}

interface IntakeState {
  waiting: number;
  progress: UploadProgress | null;
  /** the copy is on disk and is being hashed and stored */
  storing: boolean;
  cancel: (() => void) | null;
}

export const useIntake = create<IntakeState>(() => ({ waiting: 0, progress: null, storing: false, cancel: null }));

/** A screen that keeps dropped files for itself instead of having them opened. */
export const useTaker = create<{ fn: ((items: Taken[]) => void) | null; where: string }>(() => ({ fn: null, where: "" }));

let last: Promise<unknown> = Promise.resolve();
let stopped = 0;

/** Copies files into what is open now. Several drops in a row are handled one after the other. */
export function takeIn(picked: PickedFile[], then?: (items: Taken[]) => void): Promise<Taken[]> {
  if (!picked.length) return Promise.resolve([]);
  const turn = stopped;
  useIntake.setState((s) => ({ waiting: s.waiting + 1 }));
  const into = project.tag;
  const run = last.then(() => {
    if (turn !== stopped) return [];
    if (!into || into === project.tag) return store(picked, then);
    toast.error(tr("{0} not added", plural(picked.length, "file")), tr("You switched project before their turn came. Drop them again."));
    return [];
  });
  last = run.catch(() => undefined);
  void last.then(() => useIntake.setState((s) => ({ waiting: s.waiting - 1, progress: null, storing: false, cancel: null })));
  return run;
}

async function store(picked: PickedFile[], then?: (items: Taken[]) => void): Promise<Taken[]> {
  const stop = new AbortController();
  useIntake.setState({
    storing: false,
    cancel: () => {
      stopped++;
      stop.abort();
    },
  });
  try {
    const batch = await uploadBatch(picked, (progress) => useIntake.setState({ progress }), stop.signal);
    if (stop.signal.aborted) {
      void fetch(`/api/evidence/uploads/${batch}`, { method: "DELETE" });
      return [];
    }
    useIntake.setState({ storing: true, cancel: null });
    const into = project.tag;
    const job = await waitForJob<ImportReport>((await post<Job>(`/api/evidence/uploads/${batch}/commit`)).id);
    if (into !== project.tag) return []; // it is stored where it was dropped, but another project is on screen now
    if (job.status !== "done" || !job.result) {
      if (job.status !== "cancelled") toast.error(tr("The files could not be added"), job.error ?? "");
      return [];
    }
    const r = job.result;
    const items: Taken[] = [
      ...r.imported.map((i) => ({ id: i.id, name: i.name, kind: i.kind, known: false })),
      ...r.duplicates.map((d) => ({ id: d.existing_id, name: d.name, kind: null, known: true })),
    ];
    if (r.skipped.length) toast.error(tr("{0} could not be added", plural(r.skipped.length, "file")), r.skipped.slice(0, 3).map((s) => `${s.name}: ${serverText(s.reason)}`).join("\n"));
    if (r.duplicates.length) toast.info(r.duplicates.length === 1 ? tr("You already had this file") : tr("You already had {0} of these files", r.duplicates.length), r.duplicates.length === 1 ? r.duplicates[0].name : undefined);
    if (r.imported.length > 1) toast.success(tr("{0} added", plural(r.imported.length, "file")));
    if (items.length) then?.(items);
    return items;
  } catch (e) {
    if (!stop.signal.aborted) toast.error(tr("The files could not be added"), errorMessage(e));
    return [];
  }
}

/** Opens a file in the tool made for it. */
export async function openTaken(item: Taken, navigate: (to: string) => void) {
  let kind = item.kind;
  if (!kind) {
    const r = await ask(`/api/evidence/${item.id}`);
    kind = r.ok ? ((await r.json()) as { kind: EvidenceKind }).kind : "other";
  }
  // a picture dropped while Trace asks for the second one to compare is that second one
  const asked = useUi.getState().compare;
  if (kind === "image" && asked && !asked.b && asked.a.id !== item.id) useUi.getState().setCompare({ a: asked.a, b: { id: item.id, frame: null } });
  else if (kind === "image" || kind === "video") useUi.getState().openViewer({ id: item.id });
  else if (kind === "model3d") useUi.getState().openModel(item.id);
  else if (kind === "audio") navigate(`/audio?id=${item.id}`);
  else useUi.getState().setOpenEvidence(item.id);
}
