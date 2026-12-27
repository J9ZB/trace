import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Globe, Highlighter, Loader2, Maximize2, Minus, Plus, RotateCw, Save, Trash2, X } from "lucide-react";
import { JobProgress } from "@/components/JobProgress";
import { EmptyState, ErrorState, Loading, PageHeader, Section } from "@/components/ui";
import { CaptureCard } from "@/features/collect/CaptureTab";
import { api, get, patch, post, type CaptureRecord, type CaptureResult, type Job } from "@/lib/api";
import { errorMessage, shortHash } from "@/lib/format";
import { useDisplayZone } from "@/lib/queries";
import { toast } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { waitForJob } from "@/lib/ws";
import { fullUrl, urlAtText, type BrowserState, type BrowserTab, type Highlight } from "./types";
import { tr, tx } from "@/lib/i18n";

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2, 2.5, 3];

export function BrowserPage() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["browser"], queryFn: () => get<BrowserState>("/api/browser"), refetchOnWindowFocus: true });
  const highlights = useQuery({ queryKey: ["browser-highlights"], queryFn: () => get<Highlight[]>("/api/browser/highlights"), refetchOnWindowFocus: true });
  const pages = useQuery({ queryKey: ["browser-pages"], queryFn: () => get<{ total: number; items: CaptureRecord[] }>("/api/collect/captures?limit=10") });
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  const open = async (urls: string[], tab: number | null = null) => {
    setBusy(true);
    try {
      qc.setQueryData(["browser"], await post<BrowserState>("/api/browser/open", { urls, tab }));
      setUrl("");
    } catch (e) {
      toast.error(tr("The page could not be opened"), errorMessage(e));
    }
    setBusy(false);
  };
  const tabs = state.data?.tabs ?? [];
  const list = highlights.data ?? [];

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={tr("Browser")} subtitle={tr("Open web pages, highlight text and save the page.")} actions={state.data?.open && <button className="btn" onClick={() => void post<BrowserState>("/api/browser/close").then((s) => qc.setQueryData(["browser"], s), (e) => toast.error(tr("Could not close the browser"), errorMessage(e)))}>{tr("Close the browser")}</button>} />
      <div className="grid flex-1 items-start gap-5 p-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim() && !busy) void open([fullUrl(url)]); }}>
            <div className="relative min-w-0 flex-1">
              <Globe className="pointer-events-none absolute top-3 start-3 h-4 w-4 text-faint" />
              <input className="input h-10 w-full ps-9" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={tr("Address of a page")} aria-label={tr("Address of a page")} spellCheck={false} />
            </div>
            <button className="btn btn-primary h-10" disabled={!url.trim() || busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{tr(" Open page")}</button>
          </form>
          {state.isLoading ? <Loading /> : state.error ? <ErrorState error={state.error} onRetry={() => void state.refetch()} /> : !tabs.length ? (
            <EmptyState icon={<Globe className="h-9 w-9" strokeWidth={1.4} />} title={tr("No page is open")} body={tr("Pages open in a separate window with a Trace bar at the top. It is a private window: you are not signed in anywhere. Pages you visit there are written to the activity log.")} />
          ) : (
            <ul className="space-y-3" data-testid="browser-tabs">{tabs.map((t) => <TabCard key={t.id} tab={t} active={t.id === state.data?.active} />)}</ul>
          )}
          <Section title={tr("Saved pages")}>
            {pages.error ? <ErrorState error={pages.error} onRetry={() => void pages.refetch()} /> : !pages.data?.items.length ? <p className="text-[13px] text-muted">{tr("Nothing saved yet. “Save page” keeps a page as a picture and as files you can open offline.")}</p> : (
              <div className="space-y-3">{pages.data.items.map((c) => <CaptureCard key={c.id} c={c} compact />)}</div>
            )}
          </Section>
        </div>
        <Section title={tr("Highlights ({0})", list.length)}>
          {highlights.isLoading ? <Loading /> : highlights.error ? <ErrorState error={highlights.error} onRetry={() => void highlights.refetch()} /> : !list.length ? (
            <p className="text-[13px] leading-relaxed text-muted">{tr("Select text on a page and press Highlight. It is kept here with the address and the time.")}</p>
          ) : <ul className="space-y-4" data-testid="highlights">{list.map((h) => <HighlightCard key={h.id} h={h} onOpen={() => void open([urlAtText(h)])} />)}</ul>}
        </Section>
      </div>
    </div>
  );
}

function TabCard({ tab, active }: { tab: BrowserTab; active: boolean }) {
  const qc = useQueryClient();
  const [job, setJob] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const guard = async (failed: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.error(failed, errorMessage(e));
    }
  };
  const act = (what: string, zoom?: number) => guard(tr("That did not work"), async () => qc.setQueryData(["browser"], await post<BrowserState>(`/api/browser/tabs/${tab.id}/act`, { do: what, zoom })));
  const highlight = () => guard(tr("Nothing was highlighted"), async () => {
    await post(`/api/browser/tabs/${tab.id}/highlight`);
    await qc.invalidateQueries({ queryKey: ["browser-highlights"] });
    toast.success(tr("Highlighted"), tr("It is in the list of highlights."));
  });
  const record = () => guard(tr("The page could not be saved"), async () => {
    const j = await post<Job>(`/api/browser/tabs/${tab.id}/record`, {});
    setJob(j.id);
    try {
      const done = await waitForJob<CaptureResult>(j.id);
      if (done.status === "failed") throw new Error(done.error ?? tr("The page could not be saved"));
      if (done.status === "done") toast.success(tr("Page saved"), done.result?.capture.title || done.result?.capture.final_url);
      await qc.invalidateQueries({ queryKey: ["browser-pages"] });
    } finally {
      setJob(null);
    }
  });
  const step = (by: number) => {
    const at = ZOOMS.reduce((best, z, i) => (Math.abs(z - tab.zoom) < Math.abs(ZOOMS[best] - tab.zoom) ? i : best), 0);
    void act("zoom", ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, at + by))]);
  };
  const ready = !!tab.url && !tab.recording && !job;
  return (
    <li className={`rounded-lg border bg-panel ${active ? "border-accent" : "border-line"}`}>
      <div className="flex items-center gap-1 border-b border-line p-2">
        <IconButton label={tr("Back")} icon={ArrowLeft} onClick={() => void act("back")} />
        <IconButton label={tr("Forward")} icon={ArrowRight} onClick={() => void act("forward")} />
        <IconButton label={tr("Load again")} icon={tab.loading ? Loader2 : RotateCw} spin={tab.loading} onClick={() => void act("reload")} />
        <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); if (address?.trim()) void guard(tr("The page could not be opened"), async () => { qc.setQueryData(["browser"], await post<BrowserState>("/api/browser/open", { urls: [fullUrl(address)], tab: tab.id })); setAddress(null); }); }}>
          <input className="input w-full" value={address ?? tab.url} onChange={(e) => setAddress(e.target.value)} onBlur={() => setAddress(null)} aria-label={tr("Address of this tab")} spellCheck={false} />
        </form>
        <IconButton label={tr("Smaller")} icon={Minus} onClick={() => step(-1)} />
        <button className="w-12 text-center text-xs text-muted tabular-nums hover:text-fg" title={tr("Normal size")} onClick={() => void act("zoom", 1)}>{Math.round(tab.zoom * 100)}%</button>
        <IconButton label={tr("Larger")} icon={Plus} onClick={() => step(1)} />
        <IconButton label={tr("Close this tab")} icon={X} onClick={() => void act("close")} />
      </div>
      <div className="p-3">
        <div className="mb-3 flex items-baseline gap-3">
          <span className="min-w-0 truncate text-sm font-semibold" dir="auto">{tab.title || tab.url || tr("New tab")}</span>
          {tab.http_status !== null && tab.http_status >= 400 && <span className="shrink-0 text-xs text-warn">{tx("The site answered {0}", tab.http_status)}</span>}
        </div>
        {tab.error && <p className="mb-3 text-[13px] text-danger" role="alert">{tab.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-sm btn-primary" disabled={!ready} onClick={() => void record()}>{job || tab.recording ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}{tr(" Save page")}</button>
          <button className="btn btn-sm" disabled={!ready} onClick={() => void highlight()} title={tr("Save the selected text")}><Highlighter className="h-3.5 w-3.5" />{tr(" Highlight")}</button>
          <button className="btn btn-sm" onClick={() => void act("front")}><Maximize2 className="h-3.5 w-3.5" />{tr(" Show window")}</button>
          <button className="btn btn-sm" disabled={!tab.url} onClick={() => void guard(tr("Could not copy"), async () => { await navigator.clipboard.writeText(tab.url); toast.success(tr("Address copied")); })}><Copy className="h-3.5 w-3.5" />{tr(" Copy link")}</button>
          {tab.url && <a className="btn btn-sm" href={tab.url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" />{tr(" Open in my browser")}</a>}
        </div>
        {job && <div className="mt-3"><JobProgress jobId={job} cancellable /></div>}
      </div>
    </li>
  );
}

function IconButton({ label, icon: Icon, onClick, spin }: { label: string; icon: typeof Globe; onClick: () => void; spin?: boolean }) {
  return <button className="btn btn-sm btn-ghost" aria-label={label} title={label} onClick={onClick}><Icon className={`h-4 w-4 ${spin ? "animate-spin" : ""}`} /></button>;
}

function HighlightCard({ h, onOpen }: { h: Highlight; onOpen: () => void }) {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const [note, setNote] = useState(h.note);
  const [sure, setSure] = useState(false);
  const run = async (failed: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["browser-highlights"] });
    } catch (e) {
      toast.error(failed, errorMessage(e));
    }
  };
  return (
    <li>
      <blockquote dir="auto" className="max-h-52 overflow-y-auto text-[13.5px] leading-relaxed whitespace-pre-wrap">
        {h.before && <span className="text-faint">…{h.before} </span>}<mark className="rounded-sm bg-[#f2d94e] px-0.5 text-[#141414]">{h.text}</mark>{h.after && <span className="text-faint"> {h.after}…</span>}
      </blockquote>
      <p className="mt-2 truncate text-xs text-muted" dir="auto" title={h.url}>{h.title || h.url}</p>
      <p className="text-xs text-faint" title={h.sha256}>{tx("{0}, SHA-256 {1}", formatTime(h.created_at, zone), <span className="mono">{shortHash(h.sha256)}</span>)}</p>
      <input className="input mt-2 w-full" dir="auto" value={note} maxLength={5000} onChange={(e) => setNote(e.target.value)} onBlur={() => note.trim() !== h.note && void run(tr("The note was not saved"), () => patch(`/api/browser/highlights/${h.id}`, { note }))} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} placeholder={tr("Add a note")} aria-label={tr("Note")} />
      <div className="mt-2 flex gap-1.5">
        <button className="btn btn-sm" onClick={onOpen} title={tr("Open the page and scroll to this text, if it is still there")}>{tr("Open at this text")}</button>
        <button className={`btn btn-sm ${sure ? "btn-danger" : ""}`} onBlur={() => setSure(false)} onClick={() => (sure ? void run(tr("The highlight was not deleted"), () => api(`/api/browser/highlights/${h.id}`, { method: "DELETE" })) : setSure(true))}><Trash2 className="h-3.5 w-3.5" /> {sure ? tr("Press again to delete") : tr("Delete")}</button>
      </div>
    </li>
  );
}
