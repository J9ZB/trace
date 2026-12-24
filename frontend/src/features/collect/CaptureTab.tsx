import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Camera, ExternalLink, Globe } from "lucide-react";
import { get, post, type CaptureRecord, type CaptureResult, type Job } from "@/lib/api";
import { waitForJob } from "@/lib/ws";
import { toast, useUi } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { accountLabel, useAccounts } from "@/lib/accounts";
import { errorMessage } from "@/lib/format";
import { formatTime } from "@/lib/time";
import { Section } from "@/components/ui";
import { JobProgress } from "@/components/JobProgress";
import { AnalysisFollowup } from "./AnalysisFollowup";
import { caseUrl } from "@/lib/caseSwitch";

type Stage = { kind: "idle" } | { kind: "running"; jobId: string } | { kind: "done"; result: CaptureResult } | { kind: "error"; message: string };

export function CaptureTab() {
  const qc = useQueryClient();
  const [url, setUrl] = useState("");
  const [media, setMedia] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const { data: accounts } = useAccounts();
  const busy = stage.kind === "running";
  const valid = /^https?:\/\/\S+$/i.test(url.trim());

  const start = async () => {
    try {
      const job = await post<Job>("/api/collect/capture", { url: url.trim(), download_media: media, account_id: accountId ? Number(accountId) : null });
      setStage({ kind: "running", jobId: job.id });
      const done = await waitForJob<CaptureResult>(job.id);
      void qc.invalidateQueries();
      if (done.status === "done" && done.result) {
        setStage({ kind: "done", result: done.result });
        toast.success("Page captured", done.result.capture.final_url);
      } else setStage({ kind: "error", message: done.status === "cancelled" ? "Capture cancelled." : done.error ?? "Capture failed" });
    } catch (e) {
      setStage({ kind: "error", message: errorMessage(e) });
    }
  };

  return (
    <div className="space-y-5">
      <Section title="Capture a public page">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !busy) void start();
          }}
        >
          <p className="text-[13px] leading-relaxed text-muted">
            The page is opened in a headless Chromium window and saved as a full-page PNG, the rendered HTML and an MHTML archive, with the HTTP status, response headers,
            redirect chain and timestamps. Every file is hashed and logged. No login is used: only what a visitor without an account can see is captured.
          </p>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Globe className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-faint" />
              <input className="input pl-8 font-mono text-xs" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL" disabled={busy} />
            </div>
            <button className="btn btn-primary" type="submit" disabled={!valid || busy}>
              <Camera className="h-4 w-4" /> Capture
            </button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={media} onChange={(e) => setMedia(e.target.checked)} disabled={busy} />
              <span>
                Also download the page's video/audio with yt-dlp
                <span className="block text-xs text-faint">Public content only — no cookies or accounts are used. The .info.json is kept too.</span>
              </span>
            </label>
            <label className="block">
              <span className="label">Link to subject account (optional)</span>
              <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)} disabled={busy} aria-label="Subject account">
                <option value="">None</option>
                {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
              </select>
            </label>
          </div>
        </form>
      </Section>

      {stage.kind === "running" && (
        <div className="panel p-4 pt-0">
          <JobProgress jobId={stage.jobId} />
        </div>
      )}
      {stage.kind === "error" && (
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-4 text-[13px]" data-testid="capture-error">
          <div className="font-medium text-danger">Capture failed</div>
          <div className="mt-1 text-muted">{stage.message}</div>
        </div>
      )}
      {stage.kind === "done" && (
        <Section title="Capture result" actions={<button className="btn btn-ghost btn-sm" onClick={() => setStage({ kind: "idle" })}>Dismiss</button>}>
          <CaptureCard c={stage.result.capture} />
          {stage.result.analysis_job && <AnalysisFollowup jobId={stage.result.analysis_job} />}
        </Section>
      )}
      <RecentCaptures exclude={stage.kind === "done" ? stage.result.capture.id : null} />
    </div>
  );
}

const ROLE_LABEL: Record<string, string> = { png: "Screenshot (PNG)", html: "HTML", mhtml: "MHTML archive", json: "capture.json" };

export function CaptureCard({ c, compact = false }: { c: CaptureRecord; compact?: boolean }) {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const { data: accounts } = useAccounts();
  const acc = c.account_id != null ? accounts?.find((a) => a.id === c.account_id) : undefined;
  const ids = c.evidence_ids;
  const failed = !ids.png;
  return (
    <div className={`grid gap-4 ${compact ? "md:grid-cols-[200px_1fr]" : "md:grid-cols-[280px_1fr]"}`} data-testid="capture-card">
      <button className="overflow-hidden rounded-md border border-line bg-raised" onClick={() => ids.png && open(ids.png)} disabled={!ids.png} title="Open the screenshot">
        {ids.png ? <img src={caseUrl(`/api/evidence/${ids.png}/file`)} alt="" className={`w-full object-cover object-top ${compact ? "h-32" : "h-56"}`} /> : (
          <div className={`flex items-center justify-center text-faint ${compact ? "h-32" : "h-56"}`}><AlertTriangle className="h-6 w-6" /></div>
        )}
      </button>
      <div className="min-w-0 space-y-2 text-[13px]">
        <div className="truncate font-medium" title={c.title}>{c.title || "(no title)"}</div>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted">Requested</dt>
          <dd className="mono truncate" title={c.url}>{c.url}</dd>
          {c.final_url && c.final_url !== c.url && (
            <>
              <dt className="text-muted">Final URL</dt>
              <dd className="mono truncate" title={c.final_url}>{c.final_url}</dd>
            </>
          )}
          <dt className="text-muted">Captured</dt>
          <dd className="mono">{formatTime(c.captured_at, zone)}</dd>
          {acc && (
            <>
              <dt className="text-muted">Subject</dt>
              <dd className="truncate">{accountLabel(acc)}</dd>
            </>
          )}
          <dt className="text-muted">HTTP status</dt>
          <dd>{c.http_status != null ? <span className={c.http_status >= 400 ? "text-warn" : "text-ok"}>{c.http_status}</span> : "—"}{c.redirects.length > 0 && <span className="text-faint"> · {c.redirects.length} redirect(s)</span>}</dd>
          {c.media_status && (
            <>
              <dt className="text-muted">Media</dt>
              <dd className={c.media_status === "downloaded" ? "text-ok" : "text-warn"}>{c.media_status}</dd>
            </>
          )}
          {failed && c.notes && (
            <>
              <dt className="text-muted">Problem</dt>
              <dd className="text-danger">{c.notes}</dd>
            </>
          )}
        </dl>
        {!failed && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {(["png", "html", "mhtml", "json"] as const).map((r) =>
              ids[r] ? (
                <button key={r} className="btn btn-sm" onClick={() => open(ids[r]!)} title={`SHA-256 ${String(c.sha256[r] ?? "")}`}>
                  {ROLE_LABEL[r]}
                </button>
              ) : null,
            )}
            {(ids.media ?? []).map((m) => <button key={m} className="btn btn-sm" onClick={() => open(m)}>Media #{m}</button>)}
            {!compact && (
              <a className="btn btn-sm btn-ghost" href={c.final_url || c.url} target="_blank" rel="noreferrer noopener">
                <ExternalLink className="h-3.5 w-3.5" /> Open live page
              </a>
            )}
          </div>
        )}
        {!compact && Object.keys(c.headers).length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted">Response headers ({Object.keys(c.headers).length})</summary>
            <dl className="mono mt-1 grid grid-cols-[180px_1fr] gap-x-3 gap-y-0.5 text-xs">
              {Object.entries(c.headers).map(([k, v]) => (
                <div key={k} className="contents"><dt className="truncate text-faint">{k}</dt><dd className="break-all">{v}</dd></div>
              ))}
            </dl>
          </details>
        )}
      </div>
    </div>
  );
}

function RecentCaptures({ exclude }: { exclude: number | null }) {
  const { data } = useQuery({ queryKey: ["captures", "recent"], queryFn: () => get<{ total: number; items: CaptureRecord[] }>("/api/collect/captures?limit=6") });
  const items = (data?.items ?? []).filter((c) => c.id !== exclude).slice(0, 5);
  if (!data || !items.length) return null;
  return (
    <Section title={`Recent captures (${data.total})`} actions={<Link className="btn btn-sm" to="/library?view=captures">All captures</Link>}>
      <div className="space-y-4">
        {items.map((c) => <CaptureCard key={c.id} c={c} compact />)}
      </div>
    </Section>
  );
}
