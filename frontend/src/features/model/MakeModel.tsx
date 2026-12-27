import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, Loader2 } from "lucide-react";
import { CropBox, type Crop } from "@/components/CropBox";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { ErrorState } from "@/components/ui";
import { get, post, project, type Job } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import type { MadeModel, MakerStatus } from "./types";
import { tr } from "@/lib/i18n";

export function MakeModel() {
  const target = useUi((s) => s.maker);
  const close = useUi((s) => s.setMaker);
  if (!target) return null;
  return <Dialog key={`${target.id}-${target.frame}`} id={target.id} frame={target.frame} onClose={() => close(null)} />;
}

function Dialog({ id, frame, onClose }: { id: number; frame: number | null; onClose: () => void }) {
  const status = useQuery({ queryKey: ["maker-status"], queryFn: () => get<MakerStatus>("/api/models3d/status"), staleTime: 0 });
  const [crop, setCrop] = useState<Crop | null>(null);
  const [colours, setColours] = useState(true);
  const [fine, setFine] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  /** Goes on when the dialog is closed: the model then opens later from the library. */
  const start = async () => {
    setBusy(true);
    setProblem("");
    const into = project.tag;
    try {
      const j = await post<Job>("/api/models3d/make", { evidence_id: id, frame, crop, detail: fine ? "fine" : "normal", colours });
      setJob(j.id);
      const done = await waitForJob<MadeModel>(j.id);
      if (into !== project.tag) return;
      if (done.status === "done" && done.result) {
        if (done.result.note) toast.info(tr("The model has no colours"), done.result.note);
        if (here.current) useUi.getState().openModel(done.result.id);
        else toast.success(tr("The 3D model is ready"), tr("{0} is in the Library.", done.result.name));
      } else if (done.status === "failed") {
        if (here.current) setProblem(done.error ?? "");
        else toast.error(tr("The 3D model could not be made"), done.error ?? "");
      }
    } catch (e) {
      if (here.current) setProblem(errorMessage(e));
      else toast.error(tr("The 3D model could not be made"), errorMessage(e));
    }
    setJob(null);
    setBusy(false);
  };

  const s = status.data;
  return (
    <Modal title={tr("Make a 3D model")} onClose={onClose} width={720} top>
      <p className="mb-3 text-[13px] text-muted">{job ? tr("This runs on your graphics card, so other heavy programs may slow down until it is finished.") : tr("Drag a box around one object. It works best when the whole object is visible and nothing stands in front of it.")}</p>
      <div className={busy ? "pointer-events-none" : ""}>
        <CropBox src={caseUrl(`/api/browser/reverse/picture/${id}${frame !== null ? `?frame=${frame}` : ""}`)} crop={crop} onChange={setCrop} className="max-h-[42vh]" />
      </div>
      {job ? (
        <>
          <JobProgress jobId={job} />
          <div className="mt-5 flex items-center gap-4">
            <p className="flex-1 text-[13px] text-muted">{tr("You can close this and keep working. The model goes into the Library.")}</p>
            <button className="btn" onClick={onClose}>{tr("Close")}</button>
          </div>
        </>
      ) : (
        <>
          <div className="mt-2 h-8">{crop && <button className="btn btn-sm" onClick={() => setCrop(null)}>{tr("Whole picture")}</button>}</div>
          <fieldset className="mt-1 flex flex-wrap gap-x-6 gap-y-2" disabled={busy}>
            <legend className="sr-only">{tr("How to make it")}</legend>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={colours} onChange={(e) => setColours(e.target.checked)} />{tr(" Paint it with the colours of the picture")}</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={fine} onChange={(e) => setFine(e.target.checked)} />{tr(" Finer shape, takes longer")}</label>
          </fieldset>
          {status.error && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}
          {(problem || s?.problem) && <p className="mt-4 rounded-md border border-danger/50 bg-danger/10 p-3 text-[13px] text-danger" role="alert">{problem || s?.problem}</p>}
          {!problem && s?.ready && s.busy && <p className="mt-4 rounded-md border border-warn/40 bg-warn/10 p-3 text-[13px] text-warn" data-testid="card-busy">{s.busy}</p>}
          <div className="mt-5 flex items-center gap-4">
            <p className="flex-1 text-[13px] leading-relaxed text-muted">{tr("Made on this PC; the picture is not sent anywhere. The sides it does not show are guessed.")}</p>
            <button className="btn btn-primary" disabled={!s?.ready || busy} onClick={() => void start()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Box className="h-4 w-4" />}{tr(" Make 3D model")}</button>
          </div>
        </>
      )}
    </Modal>
  );
}
