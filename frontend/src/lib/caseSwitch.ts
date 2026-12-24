import type { QueryClient } from "@tanstack/react-query";
import { get, type CaseInfo } from "./api";
import { useUi } from "./stores";

let tag = "";

/** A short name for the open case, different for every case folder. */
export function caseTag(c: Pick<CaseInfo, "path" | "created_at"> | null | undefined): string {
  if (!c) return "";
  let h = 5381;
  for (const ch of `${c.path}|${c.created_at}`) h = (Math.imul(h, 33) ^ ch.codePointAt(0)!) >>> 0;
  return h.toString(36);
}

/**
 * The address of a picture or sound from the open case. Every case counts its items from 1, so without the
 * tag the browser could show a stored picture of one case as the evidence of another.
 */
export function caseUrl(path: string): string {
  return tag ? `${path}${path.includes("?") ? "&" : "?"}case=${tag}` : path;
}

export async function fetchCurrentCase(): Promise<CaseInfo | null> {
  const c = await get<CaseInfo | null>("/api/cases/current");
  tag = caseTag(c);
  return c;
}

/** Call after opening, creating or closing a case: nothing from the previous one may stay on screen. */
export async function caseChanged(qc: QueryClient): Promise<void> {
  useUi.setState({ viewer: null, openEvidence: null, openPost: null });
  const caseData = (key: unknown) => key !== "case" && key !== "cases";
  await qc.cancelQueries();
  await qc.fetchQuery({ queryKey: ["case", "current"], queryFn: fetchCurrentCase, staleTime: 0 });
  await Promise.all([
    qc.resetQueries({ predicate: (q) => caseData(q.queryKey[0]) }),
    qc.invalidateQueries({ queryKey: ["cases"] }),
  ]);
}
