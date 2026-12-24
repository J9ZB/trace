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
      toast.error("The page could not be opened", errorMessage(e));
    }
    setBusy(false);
  };
  const tabs = state.data?.tabs ?? [];
  const list = highlights.data ?? [];

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title="Browser" subtitle="Opens a clean browser window. Mark text and save pages while you read." actions={state.data?.open && <button className="btn" onClick={() => void post<BrowserState>("/api/browser/close").then((s) => qc.setQueryData(["browser"], s), (e) => toast.error("Could not close the browser", errorMessage(e)))}>Close the browser</button>} />
      <div className="grid flex-1 items-start gap-5 p-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim() && !busy) void open([fullUrl(url)]); }}>
            <div className="relative min-w-0 flex-1">
              <Globe className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-faint" />
              <input className="input h-10 w-full pl-9" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Address of a page" aria-label="Address of a page" spellCheck={false} />
            </div>
            <button className="btn btn-primary h-10" disabled={!url.trim() || busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Open page</button>
          </form>
          {state.isLoading ? <Loading /> : state.error ? <ErrorState error={state.error} onRetry={() => void state.refetch()} /> : !tabs.length ? (
            <EmptyState icon={<Globe className="h-9 w-9" strokeWidth={1.4} />} title="No page is open" body="Pages open in their own window with a small Trace bar at the top. It starts fresh each time, without your own sign-ins or history. Every page you visit there is written to the log." />
          ) : (
            <ul className="space-y-3" data-testid="browser-tabs">{tabs.map((t) => <TabCard key={t.id} tab={t} active={t.id === state.data?.active} />)}</ul>
          )}
          <Section title="Saved pages">
            {pages.error ? <ErrorState error={pages.error} onRetry={() => void pages.refetch()} /> : !pages.data?.items.length ? <p className="text-[13px] text-muted">Nothing saved yet. “Record result” keeps a page as a picture, its HTML and an archive file, each with its hash.</p> : (
              <div className="space-y-3">{pages.data.items.map((c) => <CaptureCard key={c.id} c={c} compact />)}</div>
            )}
          </Section>
        </div>
        <Section title={`Highlights (${list.length})`}>
          {highlights.isLoading ? <Loading /> : highlights.error ? <ErrorState error={highlights.error} onRetry={() => void highlights.refetch()} /> : !list.length ? (
            <p className="text-[13px] leading-relaxed text-muted">Select words on a page in the Trace browser and press Highlight. The words are kept here with the address and the time.</p>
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
  const act = (what: string, zoom?: number) => guard("That did not work", async () => qc.setQueryData(["browser"], await post<BrowserState>(`/api/browser/tabs/${tab.id}/act`, { do: what, zoom })));
  const highlight = () => guard("Nothing was highlighted", async () => {
    await post(`/api/browser/tabs/${tab.id}/highlight`);
    await qc.invalidateQueries({ queryKey: ["browser-highlights"] });
    toast.success("Highlighted", "The words are in the list of highlights.");
  });
  const record = () => guard("The page could not be recorded", async () => {
    const j = await post<Job>(`/api/browser/tabs/${tab.id}/record`, {});
    setJob(j.id);
    try {
      const done = await waitForJob<CaptureResult>(j.id);
      if (done.status === "failed") throw new Error(done.error ?? "Recording failed");
      if (done.status === "done") toast.success("Page recorded", done.result?.capture.title || done.result?.capture.final_url);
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
        <IconButton label="Back" icon={ArrowLeft} onClick={() => void act("back")} />
        <IconButton label="Forward" icon={ArrowRight} onClick={() => void act("forward")} />
        <IconButton label="Load again" icon={tab.loading ? Loader2 : RotateCw} spin={tab.loading} onClick={() => void act("reload")} />
        <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); if (address?.trim()) void guard("The page could not be opened", async () => { qc.setQueryData(["browser"], await post<BrowserState>("/api/browser/open", { urls: [fullUrl(address)], tab: tab.id })); setAddress(null); }); }}>
          <input className="input w-full" value={address ?? tab.url} onChange={(e) => setAddress(e.target.value)} onBlur={() => setAddress(null)} aria-label="Address of this tab" spellCheck={false} />
        </form>
        <IconButton label="Smaller" icon={Minus} onClick={() => step(-1)} />
        <button className="w-12 text-center text-xs text-muted tabular-nums hover:text-fg" title="Normal size" onClick={() => void act("zoom", 1)}>{Math.round(tab.zoom * 100)}%</button>
        <IconButton label="Larger" icon={Plus} onClick={() => step(1)} />
        <IconButton label="Close this tab" icon={X} onClick={() => void act("close")} />
      </div>
      <div className="p-3">
        <div className="mb-3 flex items-baseline gap-3">
          <span className="min-w-0 truncate text-sm font-semibold" dir="auto">{tab.title || tab.url || "New tab"}</span>
          {tab.http_status !== null && tab.http_status >= 400 && <span className="shrink-0 text-xs text-warn">The site answered {tab.http_status}</span>}
        </div>
        {tab.error && <p className="mb-3 text-[13px] text-danger" role="alert">{tab.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-sm btn-primary" disabled={!ready} onClick={() => void record()}>{job || tab.recording ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Record result</button>
          <button className="btn btn-sm" disabled={!ready} onClick={() => void highlight()} title="Save the words selected on the page"><Highlighter className="h-3.5 w-3.5" /> Highlight</button>
          <button className="btn btn-sm" onClick={() => void act("front")}><Maximize2 className="h-3.5 w-3.5" /> Show window</button>
          <button className="btn btn-sm" disabled={!tab.url} onClick={() => void guard("Could not copy", async () => { await navigator.clipboard.writeText(tab.url); toast.success("Address copied"); })}><Copy className="h-3.5 w-3.5" /> Copy link</button>
          {tab.url && <a className="btn btn-sm" href={tab.url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Open in my browser</a>}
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
      <p className="text-xs text-faint" title={h.sha256}>{formatTime(h.created_at, zone)}, SHA-256 <span className="mono">{shortHash(h.sha256)}</span></p>
      <input className="input mt-2 w-full" dir="auto" value={note} maxLength={5000} onChange={(e) => setNote(e.target.value)} onBlur={() => note.trim() !== h.note && void run("The note was not saved", () => patch(`/api/browser/highlights/${h.id}`, { note }))} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} placeholder="Add a note" aria-label="Note" />
      <div className="mt-2 flex gap-1.5">
        <button className="btn btn-sm" onClick={onOpen} title="Open the page and scroll to these words, if they are still there">Open at these words</button>
        <button className={`btn btn-sm ${sure ? "btn-danger" : ""}`} onBlur={() => setSure(false)} onClick={() => (sure ? void run("The highlight was not deleted", () => api(`/api/browser/highlights/${h.id}`, { method: "DELETE" })) : setSure(true))}><Trash2 className="h-3.5 w-3.5" /> {sure ? "Press again to delete" : "Delete"}</button>
      </div>
    </li>
  );
}
