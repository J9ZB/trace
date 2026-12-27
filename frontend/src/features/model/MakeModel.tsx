import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, Download, Loader2 } from "lucide-react";
import { CropBox, type Crop } from "@/components/CropBox";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { ErrorState } from "@/components/ui";
import { get, post, project, type Job } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage, formatBytes, plural } from "@/lib/format";
import { toast, useJobs, useUi } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import type { MadeModel, MakerStatus, QualityChoice } from "./types";
import { tr } from "@/lib/i18n";

const NAMES = { quick: [tr("Quick"), tr("A good first look.")], detailed: [tr("Detailed"), tr("Sharper shape and colours.")] } as const;

/** What was chosen last, for the next model. */
interface Choice { quality: QualityChoice["id"]; triangles: Partial<Record<QualityChoice["id"], number>>; colours: boolean }
const KEY = "trace.maker";
const lastChoice = (): Choice => {
  const fresh: Choice = { quality: "detailed", triangles: {}, colours: true };
  try {
    const v = { ...fresh, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Choice>) };
    return v.quality in NAMES && !!v.triangles && typeof v.triangles === "object" ? v : fresh;
  } catch {
    return fresh;
  }
};

/** 210 seconds are "3.5 minutes"; nobody can plan with more than that. */
function roughTime(seconds: number): string {
  if (seconds < 55) return plural(Math.max(10, Math.round(seconds / 10) * 10), "second");
  const half = Math.round(seconds / 30) / 2;
  return half === 1 ? tr("1 minute") : half < 10 && half % 1 ? tr("{0} minutes", half) : plural(Math.round(half), "minute");
}

export function MakeModel() {
  const target = useUi((s) => s.maker);
  const close = useUi((s) => s.setMaker);
  if (!target) return null;
  return <Dialog key={`${target.id}-${target.frame}`} id={target.id} frame={target.frame} onClose={() => close(null)} />;
}

function Dialog({ id, frame, onClose }: { id: number; frame: number | null; onClose: () => void }) {
  const status = useQuery({ queryKey: ["maker-status"], queryFn: () => get<MakerStatus>("/api/models3d/status"), staleTime: 0 });
  const [crop, setCrop] = useState<Crop | null>(null);
  const [choice, setChoice] = useState(lastChoice);
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  const s = status.data;
  const quality = s?.qualities.find((q) => q.id === choice.quality) ?? s?.qualities[0];
  const triangles = (quality && choice.triangles[quality.id]) ?? quality?.triangles;
  const seconds = quality ? (choice.colours ? quality.seconds : quality.seconds_shape) : 0;
  const measured = quality && (choice.colours ? quality.measured : quality.measured_shape);
  const choose = (c: Partial<Choice>) => {
    const next = { ...choice, ...c };
    setChoice(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* only the memory of it is lost */
    }
  };

  /** Goes on when the dialog is closed: the model then opens later from the library. */
  const start = async () => {
    setBusy(true);
    setProblem("");
    const into = project.tag;
    try {
      const j = await post<Job>("/api/models3d/make", { evidence_id: id, frame, crop, quality: quality?.id, triangles, colours: choice.colours });
      setJob(j.id);
      const done = await waitForJob<MadeModel>(j.id);
      if (into !== project.tag) return;
      if (done.status === "done" && done.result) {
        if (done.result.colours && !done.result.photo_match) toast.info(tr("The photo could not be laid on the model"), tr("Its shape differs too much, so the model has the colours the 3D maker guessed."));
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

  if (s && !s.ready) return <Setup status={s} onClose={onClose} onDone={() => void status.refetch()} />;
  return (
    <Modal title={tr("Make a 3D model")} onClose={onClose} width={720} top>
      <p className="mb-3 text-[13px] text-muted">{job ? tr("This runs on your graphics card, so other heavy programs may slow down until it is finished.") : tr("Drag a box around one object. It works best when the whole object is visible and nothing stands in front of it.")}</p>
      <div className={busy ? "pointer-events-none" : ""}>
        <CropBox src={caseUrl(`/api/browser/reverse/picture/${id}${frame !== null ? `?frame=${frame}` : ""}`)} crop={crop} onChange={setCrop} className="max-h-[42vh]" />
      </div>
      {job ? (
        <>
          <JobProgress jobId={job} />
          <TimeLeft key={job} jobId={job} seconds={seconds} />
          <div className="mt-5 flex items-center gap-4">
            <p className="flex-1 text-[13px] text-muted">{tr("You can close this and keep working. The model goes into the Library.")}</p>
            <button className="btn" onClick={onClose}>{tr("Close")}</button>
          </div>
        </>
      ) : (
        <>
          <div className="mt-2 h-8">{crop && <button className="btn btn-sm" onClick={() => setCrop(null)}>{tr("Whole picture")}</button>}</div>
          <fieldset className="mt-1" disabled={busy || !s}>
            <legend className="mb-2 text-[13px] font-semibold">{tr("Quality")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {s?.qualities.map((q) => (
                <label key={q.id} className={`cursor-pointer rounded-md border p-3 has-focus-visible:outline-2 has-focus-visible:outline-accent ${q.id === quality?.id ? "border-accent bg-accent/10" : "border-line bg-raised/40 hover:border-faint"}`}>
                  <input type="radio" name="quality" className="sr-only" checked={q.id === quality?.id} onChange={() => choose({ quality: q.id })} />
                  <span className="flex items-baseline justify-between gap-3"><span className="font-semibold">{NAMES[q.id][0]}</span><span className="text-[13px] tabular-nums text-muted">{tr("about {0}", roughTime(choice.colours ? q.seconds : q.seconds_shape))}</span></span>
                  <span className="mt-0.5 block text-[13px] text-muted">{NAMES[q.id][1]}</span>
                </label>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-3">
              <label className="flex items-center gap-2 text-sm">{tr("Triangles")}
                <select className="input w-auto tabular-nums" value={triangles ?? ""} onChange={(e) => quality && choose({ triangles: { ...choice.triangles, [quality.id]: Number(e.target.value) } })}>
                  {s?.triangles.filter((n) => n <= (quality?.triangles ?? n)).map((n) => <option key={n} value={n}>{n.toLocaleString("en-US")}{n === quality?.triangles ? ` ${tr("(most detail)")}` : ""}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={choice.colours} onChange={(e) => choose({ colours: e.target.checked })} />{tr(" Colours from the picture")}</label>
            </div>
            <p className="mt-2 text-[13px] text-muted">{tr("More triangles keep small shapes better and make a larger file. For a game or 3D print, 10,000 to 50,000 are often enough. A complicated object can end with more than you chose.")}</p>
          </fieldset>
          {status.error && <ErrorState error={status.error} onRetry={() => void status.refetch()} />}
          {problem && <Problem text={problem} />}
          {!problem && quality?.busy && <p className="mt-4 rounded-md border border-warn/40 bg-warn/10 p-3 text-[13px] text-warn" data-testid="card-busy">{quality.busy}</p>}
          <div className="mt-5 flex items-center gap-4">
            <p className="flex-1 text-[13px] leading-relaxed text-muted">{tr("Made on this PC; the picture is not sent anywhere. The sides it does not show are guessed.")}{!measured && seconds > 0 && <>{" "}{tr("The time was measured on an RTX 3070 Ti. After your first model it is taken from this PC.")}</>}</p>
            <button className="btn btn-primary" disabled={!s?.ready || busy} onClick={() => void start()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Box className="h-4 w-4" />}{tr(" Make 3D model")}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

const Problem = ({ text }: { text: string }) => <p className="mt-4 rounded-md border border-danger/50 bg-danger/10 p-3 text-[13px] text-danger" role="alert">{text}</p>;

function TimeLeft({ jobId, seconds }: { jobId: string; seconds: number }) {
  const job = useJobs((s) => s.jobs[jobId]);
  const [now, setNow] = useState(0); // seconds since it began to run
  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const began = Date.now();
    const t = setInterval(() => setNow((Date.now() - began) / 1000), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (job?.status === "queued") return <p className="mt-1 text-xs text-muted">{tr("Waits until the model before it is finished.")}</p>;
  if (!job || !running) return null;
  // A complicated object takes longer than usual. The further it is, the more its own speed counts.
  const p = job.progress;
  const own = p > 0.05 ? now / p : seconds;
  const total = seconds * (1 - p) + own * p;
  return <p className="mt-1 text-xs text-muted" data-testid="time-left">{tr("About {0} left", roughTime(total * (1 - p)))}</p>;
}

/** The 3D maker is too big to come with Trace, so it is fetched once, from here. */
function Setup({ status, onClose, onDone }: { status: MakerStatus; onClose: () => void; onDone: () => void }) {
  const [job, setJob] = useState(status.setup_job);
  const [problem, setProblem] = useState("");
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!job) return;
    let here = true;
    void waitForJob(job).then((j) => {
      if (!here) return;
      setJob(null);
      if (j.status === "failed") setProblem(j.error ?? "");
      done.current();
    });
    return () => void (here = false);
  }, [job]);
  const start = async () => {
    setProblem("");
    try {
      setJob((await post<Job>("/api/models3d/setup")).id);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };
  return (
    <Modal title={tr("Set up 3D models")} onClose={onClose} width={560} top>
      <p className="text-sm leading-relaxed">{tr("To make 3D models, Trace needs one download of {0}. After that it works without internet, and your pictures never leave this PC.", formatBytes(status.download))}</p>
      <p className="mt-2 text-[13px] leading-relaxed text-muted">{status.card ? tr("It needs a graphics card with at least 4 GB of memory, better 8.") : tr("No NVIDIA graphics card was found. Other cards with at least 4 GB of memory should work too, only slower.")}</p>
      {job && <JobProgress jobId={job} />}
      {problem && <Problem text={problem} />}
      <div className="mt-5 flex items-center gap-4">
        <p className="flex-1 text-[13px] text-muted">{job ? tr("You can close this and keep working. If you cancel, the next try goes on where it stopped.") : ""}</p>
        {job ? <button className="btn" onClick={onClose}>{tr("Close")}</button> : <button className="btn btn-primary" onClick={() => void start()}><Download className="h-4 w-4" />{tr(" Download")}</button>}
      </div>
    </Modal>
  );
}
