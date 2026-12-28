import { useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import { caseUrl } from "@/lib/caseSwitch";
import remarkGfm from "remark-gfm";
import { Link } from "react-router-dom";
import { PinButton } from "@/features/pinned/PinButton";
import { copyText } from "@/lib/copy";
import { AlertTriangle, Copy, Download, FileSpreadsheet, FileText, Images, Loader2, MapPin, Play, RefreshCw, RotateCcw, Star, X } from "lucide-react";
import { ask, get, type AnalysisSummary, type DupCluster, type DupResult, type GpsPoint, type StatRow, type ToolStatus } from "@/lib/api";
import { startAnalysis, useRunningAnalysis } from "@/lib/analysis";
import { useDisplayZone } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { formatBytes, formatDuration, plural } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader, Stat } from "@/components/ui";
import { DataTable, type Column } from "@/components/DataTable";
import { GpsMap } from "@/components/GpsMap";
import { Thumb } from "@/components/evidence";
import { tr, tx } from "@/lib/i18n";

export function AnalysisPage() {
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const running = useRunningAnalysis();
  const [summaryOpen, setSummaryOpen] = useState(false);
  const { data: s, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ["analysis", "summary"], queryFn: () => get<AnalysisSummary>("/api/analysis/summary") });
  const { data: tools } = useQuery({ queryKey: ["prereqs"], queryFn: () => get<{ items: ToolStatus[] }>("/api/system/prereqs"), staleTime: 60_000 });
  const missing = tools?.items.filter((t) => ["exiftool", "ffprobe", "ffmpeg"].includes(t.name) && !t.ok) ?? [];

  return (
    <>
      <PageHeader
        title={tr("Metadata")}
        subtitle={
          s ? (
            <>{tx("Last analysed: {0} · {1} of {2} items analysed", s.last_analysed_at ? formatTime(s.last_analysed_at, zone) : tr("never"), s.coverage.analysed, s.coverage.total)}</>
          ) : (
            tr("Metadata")
          )
        }
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => void qc.invalidateQueries({ queryKey: ["analysis"] })} title={tr("Load the page again")} disabled={isFetching}>
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />{tr(" Refresh")}
            </button>
            <button className="btn btn-primary" disabled={!!running || !s || s.coverage.pending === 0} onClick={() => startAnalysis(false)} title={s?.coverage.pending === 0 ? tr("Everything is analysed") : tr("Analyse items that have not been analysed")}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}{tr(" Analyse now")}
            </button>
            <button className="btn" disabled={!!running || !s || s.coverage.total === 0} onClick={() => startAnalysis(true)}>
              <RotateCcw className="h-4 w-4" />{tr(" Re-analyse all")}
            </button>
            <button className="btn" disabled={!s?.last_analysed_at} onClick={() => setSummaryOpen(true)}>
              <FileText className="h-4 w-4" />{tr(" Open summary")}
            </button>
            <a className={`btn ${s?.last_analysed_at ? "" : "pointer-events-none opacity-45"}`} href={caseUrl("/api/analysis/files/report.csv")} download="report.csv">
              <FileSpreadsheet className="h-4 w-4" />{tr(" Save report.csv")}
            </a>
          </>
        }
      />
      <div className="space-y-5 p-6">
        {missing.length > 0 && (
          <div className="flex gap-3 rounded-lg border border-warn/40 bg-warn/10 p-4 text-[13px]">
            <AlertTriangle className="h-5 w-5 shrink-0 text-warn" />
            <div>
              <div className="font-medium text-warn">{tr("Some helper programs are missing, so some details cannot be read")}</div>
              {missing.map((t) => (
                <div key={t.name} className="mt-1 text-muted">
                  {t.name}: <span className="mono">{t.install}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {running && (
          <div className="panel flex items-center gap-3 p-3 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            <span className="flex-1 truncate">{running.message}</span>
            <span className="tabular-nums">{Math.round(running.progress * 100)}%</span>
          </div>
        )}

        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : s ? (
          <div className="flex flex-wrap gap-x-10 gap-y-5" data-testid="stat-tiles">
            <Stat label={tr("Images")} value={`${s.images.analysed}/${s.images.total}`} />
            <Stat label={tr("Videos")} value={`${s.videos.analysed}/${s.videos.total}`} />
            <Stat label={tr("Audio files")} value={s.audio} />
            <Stat label={tr("Duplicate groups")} value={s.duplicate_groups} />
            <Stat label={tr("With a location")} value={s.gps_tagged} />
            <Stat label={tr("Video duration")} value={formatDuration(s.video_duration)} />
            <Stat
              label={tr("Dates taken")}
              value={s.date_range ? (s.date_range[0].slice(0, 10) === s.date_range[1].slice(0, 10) ? s.date_range[0].slice(0, 10) : tr("{0} to {1}", s.date_range[0].slice(0, 10), s.date_range[1].slice(0, 10))) : tr("None")}
              hint={s.weak_times ? tr("UTC. Leaves out {0} that only say when the file was last changed", plural(s.weak_times, "date")) : "UTC"}
            />
          </div>
        ) : null}

        <Tabs.Root defaultValue="dupes">
          <Tabs.List className="mb-4 flex gap-1 border-b border-line">
            {[
              ["dupes", tr("Duplicates")],
              ["images", tr("Images")],
              ["videos", tr("Videos")],
              ["gps", tr("Locations")],
            ].map(([v, l]) => (
              <Tabs.Trigger key={v} value={v} className="-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] text-muted data-[state=active]:border-accent data-[state=active]:text-accent">
                {l}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Tabs.Content value="dupes"><DuplicatesTab /></Tabs.Content>
          <Tabs.Content value="images"><ImageStats /></Tabs.Content>
          <Tabs.Content value="videos"><VideoStats /></Tabs.Content>
          <Tabs.Content value="gps"><GpsTab /></Tabs.Content>
        </Tabs.Root>
      </div>
      <SummaryDialog open={summaryOpen} onClose={() => setSummaryOpen(false)} />
    </>
  );
}

// --- Duplicates -------------------------------------------------------------------------------

const METHOD: Record<string, { label: string; help: string }> = {
  pixels: { label: tr("Same picture"), help: tr("Exactly the same picture in a different file, for example saved again.") },
  phash: { label: tr("Similar picture"), help: tr("Pictures that look alike, also when resized or cropped a little (64-bit pHash).") },
  video_keyframes: { label: tr("Similar video"), help: tr("At least 60 % of the checked frames of the shorter video are in the other one.") },
};

function DuplicatesTab() {
  const [threshold, setThreshold] = useState<number | null>(null);
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["analysis", "dupes", threshold],
    queryFn: () => get<DupResult>(`/api/analysis/duplicates${threshold != null ? `?threshold=${threshold}` : ""}`),
    placeholderData: keepPreviousData,
  });
  const t = threshold ?? data?.default_threshold ?? 8;

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center gap-4 p-4">
        <label className="flex items-center gap-3 text-[13px]">
          <span className="text-muted">{tr("Allowed difference")}</span>
          <input type="range" min={0} max={20} value={t} onChange={(e) => setThreshold(Number(e.target.value))} className="w-56 accent-[var(--color-accent)]" aria-label={tr("Allowed difference")} />
          <span className="mono w-14 tabular-nums">{tx("{0} bits", t)}</span>
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-faint" />}
        </label>
        <span className="text-xs text-faint">{tx("Lower shows closer matches only. Default {0}. This changes only what you see here; report.csv uses the default.", data?.default_threshold ?? 8)}</span>
        {data && (
          <span className="ms-auto text-xs text-muted">
            {tx("{0} same · {1} similar · {2} video", data.counts.pixels, data.counts.phash, data.counts.video_keyframes)}
          </span>
        )}
      </div>
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data || data.clusters.length === 0 ? (
        <div className="panel"><EmptyState title={tr("No duplicates")} body={tr("No similar pictures or videos. Exact copies are skipped when you import them.")} /></div>
      ) : (
        <div className="space-y-3" data-testid="dup-clusters">
          {data.clusters.map((c, i) => <ClusterCard key={`${c.method}-${c.reference_id}-${i}`} c={c} />)}
        </div>
      )}
    </div>
  );
}

function ClusterCard({ c }: { c: DupCluster }) {
  const open = useUi((s) => s.setOpenEvidence);
  const setCompare = useUi((s) => s.setCompare);
  const zone = useDisplayZone();
  const reference = c.members.find((m) => m.evidence_id === c.reference_id);
  const shot = (m: (typeof c.members)[number]) => ({ id: m.evidence_id, frame: m.kind === "video" ? 0 : null });
  return (
    <div className="panel p-4">
      <div className="mb-3 flex items-center gap-2 text-[13px]">
        <span className="chip bg-warn/15 text-warn">{METHOD[c.method]?.label ?? c.method}</span>
        <span className="font-medium">{tx("{0} items", c.members.length)}</span>
        <span className="text-xs text-faint">{METHOD[c.method]?.help}</span>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1">
        {c.members.map((m) => (
          <div key={m.evidence_id} className={`flex w-48 shrink-0 flex-col overflow-hidden rounded-md border hover:border-accent/60 ${m.evidence_id === c.reference_id ? "border-accent/50" : "border-line"}`}>
          <button onClick={() => open(m.evidence_id)} className="flex-1 text-start">
            <Thumb id={m.evidence_id} kind={m.kind} hasThumb className="aspect-[4/3] w-full" />
            <div className="space-y-0.5 p-2 text-xs">
              <div className="truncate text-[12px] font-medium" title={m.original_name}>{m.original_name}</div>
              <div className="flex items-center gap-1 text-muted">
                {m.evidence_id === c.reference_id ? (
                  <span className="flex items-center gap-1 text-accent"><Star className="h-3 w-3" />{tr(" reference")}</span>
                ) : c.method === "video_keyframes" ? (
                  <span>{m.match_fraction != null ? tr("{0} % frames match", Math.round(m.match_fraction * 100)) : tr("similar to another one in this group")}</span>
                ) : (
                  <span>{tx("{0} different", plural(m.distance, "bit"))}</span>
                )}
              </div>
              <div className="text-faint">
                {m.width ? `${m.width}×${m.height}` : ""} {m.duration != null ? `· ${formatDuration(m.duration)}` : ""} · {formatBytes(m.size)}
              </div>
              <div className="truncate text-faint">{m.capture_time_utc ? formatTime(m.capture_time_utc, zone, { seconds: false }) : tr("no date")}</div>
            </div>
          </button>
          <div className="flex justify-between border-t border-line px-1 py-0.5">
            {reference && m.evidence_id !== c.reference_id ? (
              <button className="btn btn-ghost btn-sm" onClick={() => setCompare({ a: shot(reference), b: shot(m) })} title={tr("Compare with the reference")} data-testid="dup-compare"><Images className="h-3.5 w-3.5" />{tr(" Compare")}</button>
            ) : <span />}
            <PinButton small kind="evidence" id={m.evidence_id} />
          </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// --- stats tables -----------------------------------------------------------------------------

const yesNo = (v: boolean | null | undefined, warnIfTrue = false) =>
  v == null ? <span className="text-faint">—</span> : v ? <span className={warnIfTrue ? "text-warn" : "text-ok"}>{tr("yes")}</span> : <span className="text-muted">{tr("no")}</span>;

function useStatRows(kind: "images" | "videos") {
  return useQuery({ queryKey: ["analysis", kind], queryFn: () => get<StatRow[]>(`/api/analysis/${kind}`) });
}

function ImageStats() {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const { data, isLoading, error, refetch } = useStatRows("images");
  const cols: Column<StatRow>[] = [
    { key: "evidence_id", label: "#", className: "tabular-nums text-faint" },
    { key: "original_name", label: tr("File"), className: "max-w-56 truncate font-medium" },
    { key: "size", label: tr("Size"), render: (r) => formatBytes(r.size), className: "tabular-nums" },
    { key: "dims", label: tr("Dimensions"), value: (r) => (r.width ?? 0) * (r.height ?? 0), render: (r) => (r.width ? `${r.width}×${r.height}` : "—") },
    { key: "camera", label: tr("Make / model"), value: (r) => [r.make, r.model].filter(Boolean).join(" ") || null, render: (r) => [r.make, r.model].filter(Boolean).join(" ") || "—" },
    { key: "software", label: tr("Software"), render: (r) => r.software ?? "—" },
    { key: "capture_time_utc", label: tr("Taken"), className: "mono whitespace-nowrap", render: (r) => <span className={r.capture_time_weak ? "text-warn" : ""}>{r.capture_time_utc ? formatTime(r.capture_time_utc, zone) : "—"}</span> },
    { key: "capture_time_source", label: tr("Time source"), className: "max-w-48 truncate text-muted", render: (r) => <span title={r.capture_time_source ?? ""}>{r.capture_time_source ?? "—"}</span> },
    { key: "has_gps", label: tr("GPS"), render: (r) => yesNo(r.has_gps) },
    { key: "has_exif", label: tr("EXIF"), render: (r) => yesNo(r.has_exif) },
    { key: "metadata_stripped", label: tr("No metadata"), title: tr("The file has no metadata at all. Common after an upload to social media (indicator)"), render: (r) => yesNo(r.metadata_stripped, true) },
    { key: "jpeg_quality", label: tr("JPEG quality"), title: tr("Estimated from the compression of the file"), className: "tabular-nums", render: (r) => r.jpeg_quality ?? "—" },
    { key: "thumb_mismatch", label: tr("Preview differs"), title: tr("The small preview in the file does not match the picture, so it may have been edited (indicator)"), render: (r) => (r.thumb_mismatch == null ? <span className="text-faint">{tr("no preview")}</span> : yesNo(r.thumb_mismatch, true)) },
  ];
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <DataTable
      rows={data ?? []}
      columns={cols}
      rowKey={(r) => r.evidence_id}
      onRowClick={(r) => open(r.evidence_id)}
      empty={tr("No analysed images")}
      testId="image-stats"
      toolbar={<a className="btn btn-sm" href="/api/analysis/images.csv" download><Download className="h-3.5 w-3.5" /> CSV</a>}
    />
  );
}

function VideoStats() {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const { data, isLoading, error, refetch } = useStatRows("videos");
  const cols: Column<StatRow>[] = [
    { key: "evidence_id", label: "#", className: "tabular-nums text-faint" },
    { key: "original_name", label: tr("File"), className: "max-w-56 truncate font-medium" },
    { key: "duration", label: tr("Duration"), className: "mono", render: (r) => formatDuration(r.duration, true) },
    { key: "fps", label: tr("FPS"), className: "tabular-nums", render: (r) => r.fps ?? "—" },
    { key: "codec", label: tr("Codec"), render: (r) => r.codec ?? "—" },
    { key: "res", label: tr("Resolution"), value: (r) => (r.width ?? 0) * (r.height ?? 0), render: (r) => (r.width ? `${r.width}×${r.height}` : "—") },
    { key: "rotation", label: tr("Rotation"), render: (r) => (r.rotation != null ? `${r.rotation}°` : "—") },
    { key: "capture_time_utc", label: tr("Taken"), className: "mono whitespace-nowrap", render: (r) => <span className={r.capture_time_weak ? "text-warn" : ""}>{r.capture_time_utc ? formatTime(r.capture_time_utc, zone) : "—"}</span> },
    { key: "encoder", label: tr("Encoder"), className: "max-w-40 truncate", render: (r) => r.encoder ?? "—" },
    { key: "audio", label: tr("Audio"), value: (r) => r.audio_codec, render: (r) => (r.audio_codec ? `${r.audio_codec} · ${r.audio_channels ?? "?"}ch · ${r.sample_rate ?? "?"} Hz` : tr("none")) },
    { key: "keyframes", label: tr("Keyframes"), className: "tabular-nums", render: (r) => r.keyframes ?? "—" },
    { key: "has_gps", label: tr("GPS"), render: (r) => yesNo(r.has_gps) },
  ];
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <DataTable
      rows={data ?? []}
      columns={cols}
      rowKey={(r) => r.evidence_id}
      onRowClick={(r) => open(r.evidence_id)}
      empty={tr("No analysed videos")}
      testId="video-stats"
      toolbar={<a className="btn btn-sm" href="/api/analysis/videos.csv" download><Download className="h-3.5 w-3.5" /> CSV</a>}
    />
  );
}

// --- GPS --------------------------------------------------------------------------------------

function GpsTab() {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const [focus, setFocus] = useState<GpsPoint | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["analysis", "gps"], queryFn: () => get<GpsPoint[]>("/api/analysis/gps") });
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  const pts = data ?? [];
  if (pts.length === 0) return <div className="panel"><EmptyState title={tr("No files with a location")} body={tr("None of your files say where they were taken.")} /></div>;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_460px]">
      <GpsMap points={pts} onSelect={open} focus={focus} className="h-[max(320px,calc(100vh-390px))]" />
      <div className="panel max-h-[max(320px,calc(100vh-390px))] overflow-auto">
        <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
          <span className="flex-1 text-xs text-muted">{plural(pts.length, "file")}</span>
          <a className="btn btn-sm" href="/api/analysis/locations.csv" download title={tr("For Excel")}><Download className="h-3.5 w-3.5" /> CSV</a>
          <a className="btn btn-sm" href="/api/analysis/locations.kml" download title={tr("For Google Earth")}><Download className="h-3.5 w-3.5" /> KML</a>
        </div>
        <table className="w-full text-start text-xs" data-testid="gps-table">
          <thead className="sticky top-0 bg-panel-2 text-xs text-faint">
            <tr><th className="px-3 py-2 font-medium">{tr("File")}</th><th className="px-3 py-2 font-medium">{tr("Lat, lon")}</th><th className="px-3 py-2 font-medium">{tr("Taken")}</th><th /></tr>
          </thead>
          <tbody>
            {pts.map((p) => (
              <tr key={p.evidence_id} className="cursor-pointer border-t border-line hover:bg-raised" onClick={() => setFocus(p)} onDoubleClick={() => open(p.evidence_id)} title={tr("Click to show on the map, double-click for details")}>
                <td className="max-w-40 truncate px-3 py-1.5 font-medium">{p.original_name}</td>
                <td className="mono px-3 py-1.5 whitespace-nowrap">{p.lat.toFixed(6)}, {p.lon.toFixed(6)}</td>
                <td className="mono px-3 py-1.5 whitespace-nowrap text-muted">{p.capture_time_utc ? formatTime(p.capture_time_utc, zone, { seconds: false }) : "—"}</td>
                <td className="px-1 whitespace-nowrap" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                  <button className="btn btn-ghost btn-sm h-6 px-1" aria-label={tr("Copy the coordinates")} title={tr("Copy the coordinates")} onClick={() => void copyText(`${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`)}><Copy className="h-3.5 w-3.5" /></button>
                  <Link className="btn btn-ghost btn-sm h-6 px-1" aria-label={tr("Open on the map")} title={tr("Open on the map")} to={`/landmark?${new URLSearchParams({ lat: String(p.lat), lon: String(p.lon), label: p.original_name, how: `Location stored in ${p.original_name}` })}`}><MapPin className="h-3.5 w-3.5" /></Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// --- summary.md -------------------------------------------------------------------------------

function SummaryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["analysis", "summary.md"],
    queryFn: async () => {
      const r = await ask("/api/analysis/files/summary.md");
      if (!r.ok) throw new Error((await r.json()).detail ?? r.statusText);
      // the file itself carries its direction for other programs
      return (await r.text()).replace(/^<div dir="rtl">\s*|\s*<\/div>\s*$/g, "");
    },
    enabled: open,
  });
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="fixed top-[5%] left-1/2 z-50 flex max-h-[90vh] w-[min(900px,94vw)] -translate-x-1/2 flex-col rounded-xl border border-line-strong bg-panel shadow-2xl" aria-describedby={undefined}>
          <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-5">
            <Dialog.Title className="flex-1 text-[15px] font-semibold">{tr("summary.md")}</Dialog.Title>
            <a className="btn btn-sm" href="/api/analysis/files/summary.md" download><Download className="h-3.5 w-3.5" />{tr(" Download")}</a>
            <Dialog.Close className="text-faint hover:text-fg" aria-label={tr("Close")}><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="markdown overflow-y-auto p-6" data-testid="summary-md">
            {isLoading ? <Loading /> : error ? <ErrorState error={error} /> : <Markdown remarkPlugins={[remarkGfm]}>{data ?? ""}</Markdown>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
