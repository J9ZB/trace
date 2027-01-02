import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, FileText, Loader2, Network, RotateCw, Square } from "lucide-react";
import { ErrorState, Loading, ProgressBar } from "@/components/ui";
import { useBoard } from "@/features/board/store";
import { PinButton } from "@/features/pinned/PinButton";
import { get, post } from "@/lib/api";
import { errorMessage } from "@/lib/format";
import { tr, tx } from "@/lib/i18n";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { safeUrl } from "@/lib/safeUrl";
import { thingName } from "@/lib/serverText";
import { toast, useUi } from "@/lib/stores";
import { caseUrl } from "@/lib/caseSwitch";
import { formatTime } from "@/lib/time";
import { countryName, Facts } from "./Facts";
import { sitesFor } from "./sites";
import { KIND_NAME, type Answer, type LookUp, type Page, type UsernameAnswer } from "./types";
import { SiteLinks } from "./Websites";

const waiting = (x: { status: string }) => x.status === "waiting" || x.status === "asking";

/** The findings as a note for the board: what was found, by whom, and nothing else. */
export function asNote(d: LookUp): string {
  const line = (f: NonNullable<Answer["facts"]>[number]) => `- ${thingName(f.label)}: ${[f.text, f.country && countryName(f.country), f.say && thingName(f.say)].filter(Boolean).join(", ")}`;
  const parts = d.sources.filter((s) => s.status === "found").map((s) => [`**${s.service}**`, ...(s.facts ?? []).slice(0, 8).map(line), ...((s.facts?.length ?? 0) > 8 ? [tr("and {0} more", s.facts!.length - 8)] : [])].join("\n"));
  if (d.username?.found.length) parts.push(d.username.found.slice(0, 20).map((p) => `- [${p.name}](${p.url})`).join("\n") + (d.username.found.length > 20 ? `\n${tr("and {0} more", d.username.found.length - 20)}` : ""));
  return [`**${KIND_NAME[d.kind]}: ${d.target}**`, ...parts].join("\n\n");
}

export function Result({ id }: { id: number }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const zone = useDisplayZone();
  const { data: kase } = useCurrentCase();
  const [busy, setBusy] = useState("");
  const { data: d, error, refetch } = useQuery({ queryKey: ["lookup", id], queryFn: () => get<LookUp>(`/api/lookup/${id}`), refetchInterval: (q) => (q.state.data?.status === "running" ? 700 : false) });
  const over = d && d.status !== "running";
  useEffect(() => {
    if (over) void qc.invalidateQueries({ queryKey: ["lookups"] });
  }, [over, qc]);
  if (error) return <div className="p-8"><ErrorState error={error} onRetry={() => void refetch()} /></div>;
  if (!d) return <Loading />;

  const run = async (what: string, bad: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast.error(bad, errorMessage(e));
    }
    setBusy("");
  };
  const save = () => run("save", tr("Could not save"), async () => {
    const made = await post<{ id: number }>(`/api/lookup/${id}/save`);
    void qc.invalidateQueries({ queryKey: ["evidence"] });
    toast.success(tr("Saved to the library"));
    useUi.getState().setOpenEvidence(made.id);
  });
  const board = () => run("board", tr("Could not add to the board"), async () => {
    await useBoard.getState().send(kase!.path, "note", null, { text: asNote(d) });
    toast.success(tr("Added to the board"));
  });

  const found = d.sources.filter((s) => s.status === "found");
  const nothing = d.sources.filter((s) => s.status === "nothing");
  const failed = d.sources.filter((s) => s.status === "failed");
  const skipped = d.sources.filter((s) => s.status === "skipped");
  const open = d.sources.filter(waiting);
  const done = d.sources.length - open.length;
  const u = d.username;
  const from = tr("Look up");
  const asked = d.sources.length > 0 || !!u;
  const cut = u?.status === "skipped";
  const answered = nothing.length > 0 || u?.status === "found" || (cut && u.done > 0);
  const gaps = failed.length > 0 || skipped.length > 0 || u?.status === "failed" || cut;
  const known = d.local.length > 0 && <section><h2 className="title mb-3 text-[28px]">{tr("Known without asking")}</h2><Facts facts={d.local} from={from} /></section>;
  return (
    <div className="px-8 pt-8 pb-12" data-testid="lookup-result" data-status={d.status}>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-[1_1_24rem]">
          <p className="text-[14px] text-muted">{KIND_NAME[d.kind]}</p>
          <h1 className={`title mt-1 pb-[0.12em] !leading-[0.95] ${d.target.length > 24 ? "text-[clamp(26px,2.6vw,38px)] break-all" : "text-[clamp(36px,4.6vw,68px)] break-words"}`}><bdi>{d.target}</bdi></h1>
          <p className="mt-1 text-[13px] text-muted">{tr("Asked on {0}", formatTime(d.created_at, zone))}{d.status === "stopped" && `. ${tr("Stopped before the end")}`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {d.status === "running" ? <button className="btn" onClick={() => void run("stop", tr("Could not stop"), () => post(`/api/lookup/${id}/stop`))} disabled={!!busy}><Square className="h-3.5 w-3.5" />{tr("Stop")}</button> : (
            <>
              <button className="btn btn-sm" onClick={() => navigate(`/lookup?${new URLSearchParams({ kind: d.kind, q: d.target })}`)}><RotateCw className="h-3.5 w-3.5" />{tr("Ask again")}</button>
              <button className="btn btn-sm" onClick={() => void save()} disabled={!!busy}>{busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}{tr("Save to library")}</button>
              <button className="btn btn-sm" onClick={() => void board()} disabled={!!busy || !kase}><Network className="h-3.5 w-3.5" />{tr("Send to board")}</button>
              <PinButton kind="lookup" id={id} />
            </>
          )}
        </div>
      </div>
      {d.status === "running" && <Running done={done} of={d.sources.length} now={open.filter((s) => s.status === "asking")} u={u} />}
      {d.problem && <p className="mt-4 text-[14px] text-warn">{thingName(d.problem)}</p>}

      <div className="mt-8 grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-10">
          {u && <Usernames u={u} />}
          {found.map((s) => <Found key={s.id} s={s} id={id} from={from} />)}
          {!asked && known}
          {over && asked && !found.length && !u?.found.length && (d.sources.length > 0 || !u?.done) && <p className="text-[16px]">{!gaps ? tr("No source knows anything about this. That does not prove that there is nothing.") : answered ? tr("Nothing was found so far, but not everybody answered.") : d.status === "stopped" ? tr("It was stopped before anybody answered.") : tr("No source gave an answer. Check your internet connection and ask again.")}</p>}
        </div>
        <div className="space-y-10">
          {asked && known}
          {failed.length > 0 && (
            <section data-testid="failed">
              <h2 className="title mb-2 text-[28px]">{tr("No answer")}</h2>
              <p className="mb-2 text-[13px] text-muted">{tr("These say nothing either way. Ask again later or open them yourself.")}</p>
              <ul>{failed.map((s) => <li key={s.id} className="border-t border-line py-2 text-[14px]"><OutLink s={s} /><span className="block text-[13px] text-warn">{thingName(s.problem ?? "")}</span></li>)}</ul>
            </section>
          )}
          {nothing.length > 0 && (
            <section data-testid="nothing">
              <h2 className="title mb-2 text-[28px]">{tr("Nothing found")}</h2>
              <ul>{nothing.map((s) => <li key={s.id} className="border-t border-line py-2 text-[14px]"><OutLink s={s} /></li>)}</ul>
            </section>
          )}
          {skipped.length > 0 && <p className="text-[13px] text-muted">{tx("Not asked: {0}", <bdi>{skipped.map((s) => s.service).join(", ")}</bdi>)}</p>}
          {over && sitesFor(d.kind).length > 0 && <section><h2 className="title mb-2 text-[28px]">{tr("Open it on other websites")}</h2><SiteLinks kind={d.kind} target={d.target} /></section>}
        </div>
      </div>
    </div>
  );
}

function Running({ done, of, now, u }: { done: number; of: number; now: Answer[]; u?: UsernameAnswer }) {
  const names = u && waiting(u) && !now.length;
  return (
    <div className="mt-6 max-w-3xl" role="status">
      <ProgressBar value={names ? (u.asked ? u.done / u.asked : 0) : of ? done / of : 0} />
      <p className="mt-2 text-[13px] text-muted">{names ? tr("{0} of {1} websites asked", u.done, u.asked) : now.length ? tx("Asking {0}", <bdi>{now.map((s) => s.service).join(", ")}</bdi>) : tr("Starting…")}</p>
    </div>
  );
}

function OutLink({ s }: { s: Answer }) {
  const url = s.url ? safeUrl(s.url) : null;
  return url ? <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium hover:text-accent"><bdi>{s.service}</bdi><ExternalLink className="h-3 w-3 text-faint" /></a> : <bdi className="font-medium">{s.service}</bdi>;
}

function Found({ s, id, from }: { s: Answer; id: number; from: string }) {
  const zone = useDisplayZone();
  const [all, setAll] = useState(false);
  const facts = s.facts ?? [];
  const shown = all || facts.length <= 14 ? facts : facts.slice(0, 12);
  return (
    <section data-testid={`found-${s.id}`}>
      <h2 className="mb-2 text-[18px] font-semibold"><OutLink s={s} /></h2>
      <Facts facts={shown} from={`${from}, ${s.service}`} />
      {shown.length < facts.length && <button className="btn btn-sm mt-2" onClick={() => setAll(true)}>{tr("Show {0} more", facts.length - shown.length)}</button>}
      <details className="mt-2 text-[13px] text-muted">
        <summary className="cursor-pointer hover:text-fg">{tr("Where this comes from")}</summary>
        <p className="mt-2">{s.time && tr("Answer of {0}", formatTime(s.time, zone))}</p>
        <ul className="mt-1 space-y-1">{s.files?.map((f) => <li key={f.file}><a className="underline underline-offset-3 hover:text-accent" href={caseUrl(`/api/lookup/${id}/raw/${encodeURIComponent(f.file)}`)} target="_blank" rel="noreferrer">{tr("Answer as it came")}</a>{f.cut && ` ${tr("(only the beginning)")}`} <bdi className="mono block break-all text-faint">{f.url}<br />SHA-256 {f.sha256}</bdi></li>)}</ul>
      </details>
    </section>
  );
}

/** Groups of the list of websites, with the words of Trace. */
const CATEGORY: Record<string, string> = {
  social: tr("Social media"), coding: tr("Programming"), gaming: tr("Games"), images: tr("Pictures"), music: tr("Music"), video: tr("Videos"), blog: tr("Blogs"), business: tr("Business"), finance: tr("Money"),
  news: tr("News"), hobby: tr("Hobbies"), health: tr("Health"), shopping: tr("Shopping"), tech: tr("Technology"), art: tr("Art"), political: tr("Politics"), misc: tr("Other"), dating: tr("Dating"), archived: tr("Archives"),
};

function Usernames({ u }: { u: UsernameAnswer }) {
  const groups = new Map<string, Page[]>();
  for (const p of u.found) groups.set(CATEGORY[p.category] ?? CATEGORY.misc, [...(groups.get(CATEGORY[p.category] ?? CATEGORY.misc) ?? []), p]);
  if (u.status === "failed") return <p className="text-[15px] text-warn">{thingName(u.problem ?? "")}</p>;
  const cut = u.status === "skipped";
  if (cut && !u.done) return null;
  return (
    <section data-testid="usernames">
      <h2 className="title text-[34px]">{waiting(u) ? tr("Websites with this name") : u.found.length === 1 ? tr("One page with this name") : u.found.length ? tr("{0} pages with this name", u.found.length) : cut ? tr("No page with this name so far") : tr("No page with this name")}</h2>
      {u.found.length > 0 && <p className="mt-2 mb-4 max-w-2xl text-[14px] text-muted">{tr("The same name does not mean the same person. Compare the picture, the friends and the way of writing before you believe it.")}</p>}
      {[...groups].sort((a, b) => b[1].length - a[1].length).map(([name, pages]) => (
        <div key={name} className="grid gap-x-4 border-t border-line py-2.5 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <h3 className="pt-1 text-[13px] text-muted">{name}</h3>
          <ul className="flex flex-wrap gap-1.5">{pages.map((p) => <li key={p.url}><a className="btn btn-sm" href={safeUrl(p.url) ?? undefined} target="_blank" rel="noreferrer"><Check className="h-3 w-3 text-ok" /><bdi>{p.name}</bdi></a></li>)}</ul>
        </div>
      ))}
      {!waiting(u) && u.asked > 0 && (
        <div className="mt-3 space-y-2 text-[13px] text-muted">
          {cut && <p>{tr("Stopped after {0} of {1} websites.", u.done, u.asked)}</p>}
          <p>{tr("{0} websites asked: {1} have no page with this name, {2} did not say.", cut ? u.done : u.asked, u.no ?? 0, u.unsure.length)}{!!u.blocked && ` ${tr("{0} more do not want to be checked by programs.", u.blocked)}`}</p>
          {u.unsure.length > 0 && (
            <details>
              <summary className="cursor-pointer hover:text-fg">{tr("Open the ones that did not say")}</summary>
              <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1">{u.unsure.map((p) => <li key={p.url}><a className="underline underline-offset-3 hover:text-accent" href={safeUrl(p.url) ?? undefined} target="_blank" rel="noreferrer"><bdi>{p.name}</bdi></a></li>)}</ul>
            </details>
          )}
          <p>{tx("The list of websites is {0} by Micah Hoffman and others (CC BY-SA 4.0).", <a className="underline underline-offset-3" href="https://github.com/WebBreacher/WhatsMyName" target="_blank" rel="noreferrer">WhatsMyName</a>)}</p>
          <p><Link className="underline underline-offset-3 hover:text-accent" to="/browser">{tr("Save a page you need in the browser before it changes.")}</Link></p>
        </div>
      )}
    </section>
  );
}
