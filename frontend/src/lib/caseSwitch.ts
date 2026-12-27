import type { QueryClient } from "@tanstack/react-query";
import { get, project, type CaseInfo } from "./api";
import { useUi } from "./stores";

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
  return project.tag ? `${path}${path.includes("?") ? "&" : "?"}case=${project.tag}` : path;
}

/** Empties everything read from a project; what is on screen is read again. */
function forget(qc: QueryClient): void {
  const predicate = (q: { queryKey: readonly unknown[] }) => q.queryKey[0] !== "case" && q.queryKey[0] !== "cases";
  void qc.cancelQueries({ predicate });
  void qc.resetQueries({ predicate });
}

/**
 * Asks which project is open. If it is another one than before, the old project's data goes in the same step as
 * the new tag comes in: a list drawn in between would show the old project's items as files of the new one.
 */
export async function fetchCurrentCase({ client }: { client: QueryClient }): Promise<CaseInfo | null> {
  const c = await get<CaseInfo | null>("/api/cases/current");
  const before = project.tag;
  project.tag = caseTag(c);
  if (before && before !== project.tag) forget(client);
  return c;
}

let switching: Promise<void> = Promise.resolve();

/**
 * Call after opening, creating or closing a case: nothing from the previous one may stay on screen.
 * One at a time: the button and the message from the server come together, and two at once would cancel each other's
 * question. The first would then end with the old project still on screen, and the page would start again a moment later.
 */
export function caseChanged(qc: QueryClient): Promise<void> {
  const mine = switching.then(() => change(qc));
  switching = mine.catch(() => undefined);
  return mine;
}

async function change(qc: QueryClient): Promise<void> {
  useUi.setState({ viewer: null, openEvidence: null, openPost: null, reverse: null, model: null, maker: null, wide: null, compare: null, report: false, event: null });
  const before = project.tag;
  await qc.cancelQueries();
  await qc.fetchQuery({ queryKey: ["case", "current"], queryFn: fetchCurrentCase, staleTime: 0 });
  if (!before || before === project.tag) forget(qc);
  void qc.invalidateQueries({ queryKey: ["cases"] }); // the list of projects: nobody has to wait for it
}

/** The server says a project was opened or closed, maybe by another window of Trace. */
export async function caseMayHaveChanged(qc: QueryClient): Promise<void> {
  const c = await get<CaseInfo | null>("/api/cases/current").catch(() => undefined);
  await switching;
  if (c !== undefined && caseTag(c) !== project.tag) await caseChanged(qc);
}
