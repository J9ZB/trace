import { useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { GalleryHorizontal, Loader2, Plus, X } from "lucide-react";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { ErrorState, Field, Loading } from "@/components/ui";
import { PhotoDialog } from "@/features/landmark/dialogs";
import { get, post, project, type EvidenceDetail, type Job } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import { wideProblem } from "./wide";
import { tr, tx } from "@/lib/i18n";

interface Made { id: number; name: string; used: number; offered: number; note: string }
const MOST = 20;

export function WideDialog() {
  const start = useUi((s) => s.wide);
  const setWide = useUi((s) => s.setWide);
  if (start === null) return null;
  return <Dialog key={start} start={start} onClose={() => setWide(null)} />;
}

function Dialog({ start, onClose }: { start: number; onClose: () => void }) {
  const [ids, setIds] = useState([start]);
  const items = useQueries({ queries: ids.map((id) => ({ queryKey: ["evidence-detail", id], queryFn: () => get<EvidenceDetail>(`/api/evidence/${id}/detail`) })) });
  const [from, setFrom] = useState("0");
  const [to, setTo] = useState("");
  const [adding, setAdding] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const first = items[0].data;
  const video = first?.evidence.kind === "video";
  const length = first?.metadata?.duration ?? null;
  const why = wideProblem(video, ids.length, from, to, length);

  /** Goes on when the dialog is closed: the picture is then found in the library. */
  const make = async () => {
    setBusy(true);
    setProblem("");
    const into = project.tag;
    try {
      const j = await post<Job>("/api/where/wide", { ids, ...(video ? { t0: Number(from || 0), t1: to ? Number(to) : null } : {}) });
      setJob(j.id);
      const done = await waitForJob<Made>(j.id);
      if (into !== project.tag) return;
      if (done.status === "done" && done.result) {
        const r = done.result;
        toast.success(tr("The wide picture is ready"), r.used < r.offered ? tr("{0} of {1} pictures fitted together.", r.used, r.offered) : tr("{0} is in the Library.", r.name));
        if (here.current) {
          onClose();
          useUi.getState().openViewer({ id: r.id });
        }
      } else if (done.status === "failed") {
        if (here.current) setProblem(done.error ?? "");
        else toast.error(tr("The wide picture could not be made"), done.error ?? "");
      }
    } catch (e) {
      if (here.current) setProblem(errorMessage(e));
      else toast.error(tr("The wide picture could not be made"), errorMessage(e));
    }
    setJob(null);
    setBusy(false);
  };
  if (adding) return <PhotoDialog whole start={null} title={tr("Another picture of the same scene")} onClose={() => setAdding(false)} onUse={(c) => { setIds((l) => (l.includes(c.evidence_id) ? l : [...l, c.evidence_id])); setAdding(false); }} />;
  return (
    <Modal title={tr("Make a wide picture")} onClose={onClose} width={720} top>
      {items[0].error ? <ErrorState error={items[0].error} onRetry={() => void items[0].refetch()} /> : !first ? <Loading /> : (
        <>
          <p className="mb-4 max-w-[75ch] text-[13px] leading-relaxed text-muted">{video ? tr("Joins the frames of a video in which the camera turns, so that the whole scene is in one picture. Choose the part where it turns.") : tr("Joins photos that were taken from the same spot. Each one has to show a part of the one before.")}</p>
          {video ? (
            <div className="flex items-end gap-3">
              <Field label={tr("From second")}><input className="input w-28 tabular-nums" inputMode="decimal" aria-label={tr("From second")} disabled={busy} value={from} onChange={(e) => setFrom(e.target.value.replace(",", "."))} /></Field>
              <Field label={tr("To second")}><input className="input w-28 tabular-nums" inputMode="decimal" aria-label={tr("To second")} disabled={busy} value={to} placeholder={length !== null ? length.toFixed(1) : "End"} onChange={(e) => setTo(e.target.value.replace(",", "."))} /></Field>
              {length !== null && <p className="pb-2 text-[13px] text-muted">{tx("The video is {0} seconds long.", length.toFixed(1))}</p>}
            </div>
          ) : (
            <ul className="flex flex-wrap gap-2" data-testid="wide-pictures">
              {ids.map((id, i) => {
                const name = items[i].data?.evidence.original_name ?? tr("Picture");
                return (
                  <li key={id} className="relative w-36">
                    <img src={caseUrl(`/api/evidence/${id}/thumb`)} alt={name} className="h-24 w-36 rounded-md bg-well object-cover" />
                    <span className="mt-1 block truncate text-xs text-muted" title={name}>{name}</span>
                    {ids.length > 1 && !busy && <button className="btn btn-sm absolute end-1 top-1 bg-panel px-1" aria-label={tr("Remove {0}", name)} onClick={() => setIds(ids.filter((x) => x !== id))}><X className="h-3.5 w-3.5" /></button>}
                  </li>
                );
              })}
              {ids.length < MOST && !busy && <li><button className="flex h-24 w-36 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line-strong text-[13px] text-muted hover:border-accent hover:text-fg" onClick={() => setAdding(true)}><Plus className="h-5 w-5" />{tr(" Add a picture")}</button></li>}
            </ul>
          )}
          {job && <JobProgress jobId={job} />}
          {problem && <p className="mt-4 rounded-md border border-danger/50 bg-danger/10 p-3 text-[13px] text-danger" role="alert">{problem}</p>}
          <div className="mt-5 flex items-center gap-4">
            <p className="flex-1 text-[13px] leading-relaxed text-muted">{job ? tr("You can close this and keep working. The picture goes into the Library.") : why || tr("The frames are only moved and blended, nothing is added. Things that moved can be cut off or appear twice.")}</p>
            {job ? <button className="btn" onClick={onClose}>{tr("Close")}</button> : <button className="btn btn-primary" disabled={!!why || busy} onClick={() => void make()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GalleryHorizontal className="h-4 w-4" />}{tr(" Make wide picture")}</button>}
          </div>
        </>
      )}
    </Modal>
  );
}
