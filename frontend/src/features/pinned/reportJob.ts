import { create } from "zustand";
import { drawBoard } from "@/features/board/picture";
import { useBoard } from "@/features/board/store";
import type { Card, CardInfo, Group, Snap, Thread } from "@/features/board/model";
import { get, post, project, type Job } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { toast, useUi } from "@/lib/stores";
import { waitForJob } from "@/lib/ws";
import { tr } from "@/lib/i18n";

export interface Made { files: { name: string; url: string; sha256: string; size: number }[]; pins: number }
export interface BoardNow { cards: Card[]; groups: Group[]; edges: Thread[]; info: Record<string, CardInfo> }
export interface ReportForm { title: string; scope: string; pinned: boolean; items: boolean; timeline: boolean; log: boolean; board: boolean; pictures: string[] }

/** The report in progress or just made. It lives outside the window, so the window can be hidden and opened again. */
interface ReportState {
  /** the project it belongs to: in another project it does not count */
  tag: string;
  form: ReportForm | null;
  busy: boolean;
  job: string | null;
  made: Made | null;
}

export const useReport = create<ReportState>(() => ({ tag: "", form: null, busy: false, job: null, made: null }));

export const setReportState = (change: Partial<ReportState>) =>
  useReport.setState((s) => ({ ...(s.tag === project.tag ? s : { form: null, busy: false, job: null, made: null }), ...change, tag: project.tag }));

const byId = <T extends { id: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.id, r]));

export async function makeReport(form: ReportForm, now: ReportForm, name: string, zone: string): Promise<void> {
  const tag = project.tag;
  const elsewhere = () => project.tag !== tag; // another project was opened meanwhile
  setReportState({ form, busy: true, job: null, made: null });
  const { board, ...want } = now; // without what is ticked but empty
  let made: Made | null = null;
  try {
    let board_png: string | null = null;
    if (board) {
      if (!(await useBoard.getState().flush())) throw new Error(tr("The board has edits that could not be saved. Save them first."));
      const b = await get<BoardNow>("/api/board");
      if (elsewhere()) return;
      const snap: Snap = { cards: byId(b.cards), groups: byId(b.groups), edges: byId(b.edges) };
      board_png = await (await drawBoard(snap, b.info, name, zone)).png();
    }
    if (elsewhere()) return;
    const started = await post<Job>("/api/report", { ...want, title: want.title.trim(), scope: want.scope.trim(), board_png });
    if (elsewhere()) return;
    setReportState({ job: started.id });
    const done = await waitForJob<Made>(started.id);
    if (elsewhere()) return;
    if (done.status === "failed") toast.error(tr("The report could not be made"), done.error ?? "");
    if (done.status === "done") made = done.result;
  } catch (e) {
    if (elsewhere()) return;
    toast.error(tr("The report could not be made"), errorMessage(e));
  }
  setReportState({ busy: false, job: null, made });
  if (made && !useUi.getState().report) {
    toast.success(tr("Your report is ready"), made.files[0].name, { label: tr("Open"), run: () => project.tag === tag && useUi.getState().setReport(true) });
  }
}
