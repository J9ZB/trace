import type { QueryClient } from "@tanstack/react-query";
import { settleBoard } from "@/features/board/store";
import { post, type CaseInfo } from "./api";
import { caseChanged } from "./caseSwitch";
import { errorMessage } from "./format";
import { toast } from "./stores";
import { tr } from "@/lib/i18n";

/** Leaves the open project and goes back to the workspace that is always there. */
export async function toWorkspace(qc: QueryClient) {
  if (!(await settleBoard())) return;
  try {
    await post<CaseInfo>("/api/cases/workspace");
    await caseChanged(qc);
  } catch (e) {
    toast.error(tr("Your workspace could not be opened"), errorMessage(e));
  }
}
