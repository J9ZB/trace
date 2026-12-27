import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, Loader2, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { get, post, type AuditEntry, type LogPage as LogPageT, type VerifyResult } from "@/lib/api";
import { useDisplayZone } from "@/lib/queries";
import { formatTime } from "@/lib/time";
import { errorMessage, shortHash, plural } from "@/lib/format";
import { toast } from "@/lib/stores";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { tr, tx } from "@/lib/i18n";

const PAGE = 100;

export function LogPage() {
  const zone = useDisplayZone();
  const [params, setParams] = useSearchParams();
  const [action, setAction] = useState("");
  const [targetType, setTargetType] = useState("");
  const [q, setQ] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams({ offset: String(page * PAGE), limit: String(PAGE) });
    if (action) p.set("action", action);
    if (targetType) p.set("target_type", targetType);
    if (q) p.set("q", q);
    // date inputs are local calendar days in the browser; convert to UTC ISO bounds
    if (since) p.set("since", new Date(`${since}T00:00:00`).toISOString());
    if (until) p.set("until", new Date(`${until}T23:59:59.999`).toISOString());
    return p.toString();
  }, [action, targetType, q, since, until, page]);

  const { data, isLoading, error, refetch, isPlaceholderData } = useQuery({
    queryKey: ["log", query],
    queryFn: () => get<LogPageT>(`/api/log?${query}`),
    placeholderData: keepPreviousData,
  });

  const runVerify = useMutation({
    mutationFn: () => post<VerifyResult>("/api/log/verify"),
    onSuccess: (r) => {
      setVerify(r);
      void refetch();
      if (r.ok) toast.success(tr("The log is unchanged"), tr("{0} entries checked", r.count));
      else toast.error(tr("The log was changed"), tr("{0}, first at entry #{1}", plural(r.breaks.length, "problem"), r.first_break_id));
    },
    onError: (e) => toast.error(tr("The check failed"), errorMessage(e)),
  });

  const asked = useRef(false); // the address changes only after a few renders; one wish is one check
  useEffect(() => {
    const wish = params.get("verify") === "1";
    if (wish && !asked.current) {
      setParams({}, { replace: true });
      runVerify.mutate();
    }
    asked.current = wish;
  }, [params, setParams, runVerify]);

  const broken = new Set(verify?.breaks.map((b) => b.id) ?? []);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  return (
    <>
      <PageHeader
        title={tr("Activity log")}
        subtitle={tr("Everything done in this project. Each entry is locked to the one before it, so Trace can tell if someone changes the log.")}
        actions={
          <>
            <a className="btn" href="/api/log/export?format=csv" download>
              <Download className="h-4 w-4" />{tr(" CSV")}
            </a>
            <a className="btn" href="/api/log/export?format=jsonl" download>
              <Download className="h-4 w-4" />{tr(" JSONL")}
            </a>
            <button className="btn btn-primary" onClick={() => runVerify.mutate()} disabled={runVerify.isPending}>
              {runVerify.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}{tr(" Check log")}
            </button>
          </>
        }
      />
      <div className="space-y-4 p-6">
        {verify && <VerifyBanner v={verify} zone={zone} onClose={() => setVerify(null)} onJump={(id) => {
          const row = data?.items.find((i) => i.id === id);
          if (row) setSelected(row);
        }} />}

        <div className="flex flex-wrap items-end gap-2">
          <label className="w-52">
            <span className="label">{tr("Action")}</span>
            <select className="input" value={action} onChange={(e) => { setAction(e.target.value); setPage(0); }}>
              <option value="">{tr("All actions")}</option>
              {data?.actions.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label className="w-40">
            <span className="label">{tr("Target")}</span>
            <select className="input" value={targetType} onChange={(e) => { setTargetType(e.target.value); setPage(0); }}>
              <option value="">{tr("All targets")}</option>
              {data?.target_types.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label className="w-40">
            <span className="label">{tr("From (PC date)")}</span>
            <input type="date" className="input" value={since} onChange={(e) => { setSince(e.target.value); setPage(0); }} />
          </label>
          <label className="w-40">
            <span className="label">{tr("To (PC date)")}</span>
            <input type="date" className="input" value={until} onChange={(e) => { setUntil(e.target.value); setPage(0); }} />
          </label>
          <label className="min-w-48 flex-1">
            <span className="label">{tr("Search details")}</span>
            <input className="input" placeholder={tr("file name, hash, id…")} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </label>
          {(action || targetType || q || since || until) && (
            <button className="btn btn-ghost" onClick={() => { setAction(""); setTargetType(""); setQ(""); setSince(""); setUntil(""); setPage(0); }}>
              {tr("Clear filters")}
            </button>
          )}
        </div>

        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : !data || data.items.length === 0 ? (
          <div className="panel"><EmptyState title={tr("No log entries match")} body={tr("Try clearing the filters.")} /></div>
        ) : (
          <div className="panel overflow-hidden">
            <table className="w-full text-start text-xs" data-testid="log-table">
              <thead className="bg-panel-2 text-xs text-faint">
                <tr>
                  <th className="w-16 px-3 py-2 font-medium">#</th>
                  <th className="w-56 px-3 py-2 font-medium">{tr("Time")}</th>
                  <th className="w-32 px-3 py-2 font-medium">{tr("Actor")}</th>
                  <th className="w-48 px-3 py-2 font-medium">{tr("Action")}</th>
                  <th className="w-32 px-3 py-2 font-medium">{tr("Target")}</th>
                  <th className="px-3 py-2 font-medium">{tr("Details")}</th>
                  <th className="w-32 px-3 py-2 font-medium">{tr("Entry hash")}</th>
                </tr>
              </thead>
              <tbody className={isPlaceholderData ? "opacity-70" : ""}>
                {data.items.map((e) => (
                  <tr
                    key={e.id}
                    onClick={() => setSelected(e)}
                    className={`cursor-pointer border-t border-line hover:bg-raised ${broken.has(e.id) ? "bg-danger/12 text-danger" : ""}`}
                    data-broken={broken.has(e.id) || undefined}
                  >
                    <td className="px-3 py-1.5 tabular-nums text-faint">{e.id}</td>
                    <td className="mono px-3 py-1.5 whitespace-nowrap">{formatTime(e.ts_utc, zone)}</td>
                    <td className="truncate px-3 py-1.5">{e.actor}</td>
                    <td className="px-3 py-1.5"><span className="mono text-accent">{e.action}</span></td>
                    <td className="px-3 py-1.5 text-muted">{e.target_type}{e.target_id ? ` #${e.target_id}` : ""}</td>
                    <td className="max-w-0 truncate px-3 py-1.5 text-muted">{summarise(e.details)}</td>
                    <td className="mono px-3 py-1.5 text-faint">{shortHash(e.entry_hash, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-xs text-muted">
              <span className="flex-1">{tx("{0} entries · newest first · times in {1}", data.total.toLocaleString("en-US"), zone)}</span>
              <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>{tr("Previous")}</button>
              <span className="tabular-nums">{tx("Page {0} / {1}", page + 1, pages)}</span>
              <button className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{tr("Next")}</button>
            </div>
          </div>
        )}
      </div>
      <EntryDrawer entry={selected} zone={zone} breakInfo={verify?.breaks.filter((b) => b.id === selected?.id) ?? []} onClose={() => setSelected(null)} />
    </>
  );
}

function summarise(d: Record<string, unknown>): string {
  const keys = ["original_name", "name", "archive", "path", "format", "ok", "count"];
  const parts: string[] = [];
  for (const k of keys) if (k in d) parts.push(`${k}: ${typeof d[k] === "object" ? JSON.stringify(d[k]) : String(d[k])}`);
  if (parts.length === 0) {
    const s = JSON.stringify(d);
    return s === "{}" ? "" : s;
  }
  return parts.join(" · ");
}

function VerifyBanner({ v, zone, onClose, onJump }: { v: VerifyResult; zone: string; onClose: () => void; onJump: (id: number) => void }) {
  return (
    <div className={`rounded-lg border p-4 ${v.ok ? "border-ok/40 bg-ok/8" : "border-danger/50 bg-danger/10"}`} data-testid="verify-result">
      <div className="flex items-start gap-3">
        {v.ok ? <ShieldCheck className="mt-0.5 h-5 w-5 text-ok" /> : <ShieldAlert className="mt-0.5 h-5 w-5 text-danger" />}
        <div className="min-w-0 flex-1">
          <div className={`font-medium ${v.ok ? "text-ok" : "text-danger"}`}>
            {v.ok ? tr("Log unchanged: {0} checked", plural(v.count, "log entry", "log entries")) : tr("Log changed: {0} in {1}", plural(v.breaks.length, "problem"), plural(v.count, "log entry", "log entries"))}
          </div>
          <div className="mt-0.5 text-xs text-muted">
            {tx("Checked {0} · last hash {1}", formatTime(v.verified_at, zone), <span className="mono">{v.last_hash}</span>)}
          </div>
          {!v.ok && (
            <ul className="mt-3 space-y-1.5">
              {v.breaks.map((b, i) => (
                <li key={i} className="text-xs">
                  <button className="font-medium text-danger underline-offset-2 hover:underline" onClick={() => onJump(b.id)}>{tx("Entry #{0}", b.id)}</button>{" "}
                  <span className="text-muted">— {b.message}</span>
                  {b.changed_fields && Object.keys(b.changed_fields).length > 0 && (
                    <div className="mono mt-1 ms-4 text-faint">
                      {Object.entries(b.changed_fields).map(([k, d]) => (
                        <div key={k}>
                          {tx("{0}: logged {1} → now {2}", k, <span className="text-ok">{JSON.stringify(d.logged)}</span>, <span className="text-danger">{JSON.stringify(d.now)}</span>)}
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 text-xs text-faint">{tr("This check is in the log too.")}</div>
        </div>
        <button className="text-faint hover:text-fg" onClick={onClose} aria-label={tr("Dismiss")}><X className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

function EntryDrawer({ entry, zone, breakInfo, onClose }: { entry: AuditEntry | null; zone: string; breakInfo: VerifyResult["breaks"]; onClose: () => void }) {
  return (
    <Dialog.Root open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed top-0 end-0 z-50 flex h-full w-[520px] flex-col border-s border-line-strong bg-panel shadow-2xl" aria-describedby={undefined}>
          {entry && (
            <>
              <div className="flex h-14 items-center gap-3 border-b border-line px-5">
                <Dialog.Title className="flex-1 text-[15px] font-semibold">{tx("Log entry #{0}", entry.id)}</Dialog.Title>
                <Dialog.Close className="text-faint hover:text-fg" aria-label={tr("Close")}><X className="h-4 w-4" /></Dialog.Close>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
                {breakInfo.length > 0 && (
                  <div className="rounded-md border border-danger/50 bg-danger/10 p-3 text-xs text-danger">
                    {breakInfo.map((b, i) => <div key={i}>{b.message}</div>)}
                  </div>
                )}
                <dl className="grid grid-cols-[110px_1fr] gap-y-1.5">
                  <dt className="text-muted">{tr("Time")}</dt><dd className="mono">{formatTime(entry.ts_utc, zone)}<div className="text-faint">{tx("{0} (stored, UTC)", entry.ts_utc)}</div></dd>
                  <dt className="text-muted">{tr("Actor")}</dt><dd>{entry.actor}</dd>
                  <dt className="text-muted">{tr("Action")}</dt><dd className="mono text-accent">{entry.action}</dd>
                  <dt className="text-muted">{tr("Target")}</dt><dd>{entry.target_type || "—"} {entry.target_id && `#${entry.target_id}`}</dd>
                  <dt className="text-muted">{tr("Previous hash")}</dt><dd className="mono break-all text-faint">{entry.prev_hash}</dd>
                  <dt className="text-muted">{tr("Entry hash")}</dt><dd className="mono break-all">{entry.entry_hash}</dd>
                </dl>
                <div>
                  <div className="label">{tr("Details")}</div>
                  <pre className="mono overflow-x-auto rounded-md border border-line bg-bg p-3 whitespace-pre-wrap break-all">{JSON.stringify(entry.details, null, 2)}</pre>
                </div>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
