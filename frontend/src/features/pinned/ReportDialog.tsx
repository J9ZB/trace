import { useQuery } from "@tanstack/react-query";
import { Download, FileText, FolderOpen } from "lucide-react";
import { JobProgress } from "@/components/JobProgress";
import { Modal } from "@/components/Modal";
import { ErrorState, Field } from "@/components/ui";
import { get, project } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { formatBytes, plural, shortHash } from "@/lib/format";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { reveal } from "@/lib/reveal";
import { useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { usePins } from "./pins";
import { makeReport, setReportState, useReport, type BoardNow, type ReportForm } from "./reportJob";
import { tr, tx } from "@/lib/i18n";

interface Picture { name: string; what: string; kind: string; size: number; made_at: string }

export function ReportWindow() {
  const open = useUi((s) => s.report);
  const { data: c } = useCurrentCase();
  return open && c ? <ReportDialog name={c.name} /> : null;
}

function ReportDialog({ name }: { name: string }) {
  const saved = useReport();
  const { busy, job, made, form } = saved.tag === project.tag ? saved : { busy: false, job: null, made: null, form: null };
  const close = () => {
    if (made) setReportState({ made: null });
    useUi.getState().setReport(false);
  };
  const zone = useDisplayZone();
  const { data: pins } = usePins();
  const pictures = useQuery({ queryKey: ["report-pictures"], queryFn: () => get<Picture[]>("/api/report/pictures"), staleTime: 0 });
  const board = useQuery({ queryKey: ["report-board"], queryFn: () => get<BoardNow>("/api/board"), staleTime: 0 });
  const f: ReportForm = form ?? { title: name, scope: "", pinned: true, items: true, timeline: true, log: true, board: true, pictures: [] };
  const setF = (next: ReportForm) => setReportState({ form: next });
  const cards = board.data?.cards.length ?? 0;
  const count = pins?.pins.length ?? 0;
  const chosen = f.pictures;
  const setChosen = (pictures: string[]) => setF({ ...f, pictures });
  const now = { ...f, board: f.board && cards > 0, pinned: f.pinned && count > 0 };
  const nothing = !(now.pinned || now.items || now.timeline || now.log || now.board || chosen.length || f.scope.trim());

  const tick = (k: "pinned" | "items" | "timeline" | "log" | "board", label: string, hint: string, off = false) => (
    <label className={`flex items-start gap-2.5 py-1.5 ${off ? "opacity-55" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5 h-4 w-4" checked={f[k] && !off} disabled={off || busy} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />
      <span><span className="block text-[13.5px] font-medium">{label}</span><span className="block text-xs text-muted">{hint}</span></span>
    </label>
  );

  return (
    <Modal title={made ? tr("Your report is ready") : tr("Make a report")} onClose={close} width={660}>
      {made ? (
        <div data-testid="report-ready">
          <p className="mb-4 text-[13.5px] text-muted">{tr("Saved in the exports folder of the project. The Markdown file opens in Notion or any text editor, with its pictures next to it.")}</p>
          <ul className="space-y-1.5">
            {made.files.filter((x) => /\.(pdf|md|csv)$/.test(x.name)).map((x) => (
              <li key={x.name} className="flex items-center gap-3 rounded-md bg-panel-2 px-3 py-2.5">
                <FileText className="h-5 w-5 shrink-0 text-accent" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium" title={x.name}>{x.name}</span>
                  <span className="block truncate text-xs text-muted" title={x.sha256}>{tx("{0}, SHA-256 {1}", formatBytes(x.size), shortHash(x.sha256))}</span>
                </span>
                <a className="btn btn-sm" href={caseUrl(x.url)} download={x.name} aria-label={tr("Save {0}", x.name)}><Download className="h-3.5 w-3.5" />{tr(" Save a copy")}</a>
              </li>
            ))}
          </ul>
          <div className="mt-5 flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={() => setReportState({ made: null })}>{tr("Change something")}</button>
            <button className="btn" onClick={() => reveal({ export_name: made.files[0].name })}><FolderOpen className="h-4 w-4" />{tr(" Show in folder")}</button>
            <button className="btn btn-primary" onClick={close}>{tr("Done")}</button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void makeReport(f, now, name, zone); }}>
          <Field label={tr("Title")}><input className="input" value={f.title} maxLength={200} disabled={busy} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label={tr("What it is about")} hint={tr("Optional. Shown at the top of the report.")}>
            <textarea className="input h-auto min-h-[84px] py-2" dir="auto" value={f.scope} maxLength={20000} disabled={busy} onChange={(e) => setF({ ...f, scope: e.target.value })} />
          </Field>
          <fieldset>
            <legend className="label">{tr("What goes in")}</legend>
            <div className="grid gap-x-6 sm:grid-cols-2">
              {tick("pinned", count ? plural(count, "pinned item") : tr("Pinned items"), count ? tr("With pictures, notes, times, places and hashes") : tr("Nothing is pinned yet"), !count)}
              {tick("board", tr("The board"), cards ? tr("As it is now, {0}", plural(cards, "card")) : tr("The board is empty"), !cards)}
              {tick("items", tr("List of all files"), tr("Everything in the project, with SHA-256"))}
              {tick("timeline", tr("Timeline"), tr("Every photo, post and event with a time"))}
              {tick("log", tr("Activity log and hashes"), tr("What was done, and whether the log was changed"))}
            </div>
          </fieldset>
          {board.error && <ErrorState error={board.error} onRetry={() => void board.refetch()} />}
          {pictures.error ? <ErrorState error={pictures.error} onRetry={() => void pictures.refetch()} /> : !!pictures.data?.length && (
            <fieldset>
              <legend className="label">{tr("Pictures you exported from other screens")}</legend>
              <ul className="max-h-52 space-y-0.5 overflow-y-auto rounded-md border border-line p-1.5">
                {pictures.data.map((p) => (
                  <li key={p.name}>
                    <label className="flex cursor-pointer items-center gap-2.5 rounded px-2 py-1.5 hover:bg-raised">
                      <input type="checkbox" className="h-4 w-4" checked={chosen.includes(p.name)} disabled={busy || (!chosen.includes(p.name) && chosen.length >= 50)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.name] : chosen.filter((n) => n !== p.name))} />
                      <span className="min-w-0 flex-1 truncate text-[13px]" title={p.name}>{p.what}</span>
                      <span className="text-xs text-muted tabular-nums">{formatTime(p.made_at, zone)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {job && <JobProgress jobId={job} />}
          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <span className="me-auto text-xs text-muted">{tr("Makes a PDF and a Markdown file.")}</span>
            <button type="button" className="btn btn-ghost" onClick={close}>{busy ? tr("Hide") : tr("Cancel")}</button>
            <button className="btn btn-primary" disabled={busy || nothing || !f.title.trim()}><FileText className="h-4 w-4" /> {busy ? tr("Making it…") : tr("Make the report")}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
