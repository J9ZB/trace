import { useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import * as Dialog from "@radix-ui/react-dialog";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Download, FileSpreadsheet, FileText, Loader2, Play, RefreshCw, RotateCcw, Star, X } from "lucide-react";
import { get, type AnalysisSummary, type DupCluster, type DupResult, type GpsPoint, type StatRow, type ToolStatus } from "@/lib/api";
import { startAnalysis, useRunningAnalysis } from "@/lib/analysis";
import { useDisplayZone } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { formatBytes, formatDuration } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader, Stat } from "@/components/ui";
import { DataTable, type Column } from "@/components/DataTable";
import { GpsMap } from "@/components/GpsMap";
import { Thumb } from "@/components/evidence";

const FUTURE_TABS = [
  { label: "Geolocation", phase: 4 },
  { label: "Terrain", phase: 8 },
  { label: "Map", phase: 9 },
];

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
        title="Analysis"
        subtitle={
          s ? (
            <>Last analysed: {s.last_analysed_at ? formatTime(s.last_analysed_at, zone) : "never"} · {s.coverage.analysed} of {s.coverage.total} items analysed</>
          ) : (
            "Metadata dashboard"
          )
        }
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => void qc.invalidateQueries({ queryKey: ["analysis"] })} title="Reload from the database" disabled={isFetching}>
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
            <button className="btn btn-primary" disabled={!!running || !s || s.coverage.pending === 0} onClick={() => startAnalysis(false)} title={s?.coverage.pending === 0 ? "Everything is analysed" : "Analyse items that have not been analysed"}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Analyse now
            </button>
            <button className="btn" disabled={!!running || !s || s.coverage.total === 0} onClick={() => startAnalysis(true)}>
              <RotateCcw className="h-4 w-4" /> Re-analyse all
            </button>
            <button className="btn" disabled={!s?.last_analysed_at} onClick={() => setSummaryOpen(true)}>
              <FileText className="h-4 w-4" /> Open summary
            </button>
            <a className={`btn ${s?.last_analysed_at ? "" : "pointer-events-none opacity-45"}`} href="/api/analysis/files/report.csv" target="_blank" rel="noreferrer">
              <FileSpreadsheet className="h-4 w-4" /> Open report.csv
            </a>
          </>
        }
      />
      <div className="space-y-5 p-6">
        {missing.length > 0 && (
          <div className="flex gap-3 rounded-lg border border-warn/40 bg-warn/10 p-4 text-[13px]">
            <AlertTriangle className="h-5 w-5 shrink-0 text-warn" />
            <div>
              <div className="font-medium text-warn">Some analysis tools are missing, so some metadata cannot be extracted</div>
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
          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-7" data-testid="stat-tiles">
            <Stat label="Images analysed" value={`${s.images.analysed}/${s.images.total}`} />
            <Stat label="Videos analysed" value={`${s.videos.analysed}/${s.videos.total}`} />
            <Stat label="Audio files" value={s.audio} />
            <Stat label="Duplicate groups" value={s.duplicate_groups} />
            <Stat label="GPS-tagged" value={s.gps_tagged} />
            <Stat label="Video duration" value={formatDuration(s.video_duration)} hint="hh:mm:ss total" />
            <Stat
              label="Capture date range"
              value={<span className="text-[13px] leading-tight">{s.date_range ? `${s.date_range[0].slice(0, 10)} → ${s.date_range[1].slice(0, 10)}` : "—"}</span>}
              hint={s.weak_times ? `UTC, from metadata · excludes ${s.weak_times} weak file-modified time${s.weak_times === 1 ? "" : "s"}` : "UTC dates, from metadata"}
            />
          </div>
        ) : null}

        <Tabs.Root defaultValue="dupes">
          <Tabs.List className="mb-4 flex gap-1 border-b border-line">
            {[
              ["dupes", "Duplicates"],
              ["images", "Image stats"],
              ["videos", "Video stats"],
              ["gps", "GPS points"],
            ].map(([v, l]) => (
              <Tabs.Trigger key={v} value={v} className="-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] text-muted data-[state=active]:border-accent data-[state=active]:text-accent">
                {l}
              </Tabs.Trigger>
            ))}
            {import.meta.env.DEV &&
              FUTURE_TABS.map((t) => (
                <span key={t.label} className="px-3 py-2 text-[13px] text-faint opacity-60" title={`Coming in phase ${t.phase} (dev build only)`}>
                  {t.label} <span className="chip bg-raised text-[10px]">P{t.phase}</span>
                </span>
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
  pixels: { label: "Identical pixels", help: "Decoded pixels are identical although the files differ (e.g. re-saved with other metadata)." },
  phash: { label: "Perceptual hash", help: "64-bit pHash within the threshold (Hamming distance in bits)." },
  video_keyframes: { label: "Video keyframes", help: "≥ 60 % of the shorter video's sampled frames match the other video." },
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
          <span className="text-muted">pHash threshold</span>
          <input type="range" min={0} max={20} value={t} onChange={(e) => setThreshold(Number(e.target.value))} className="w-56 accent-[var(--color-accent)]" aria-label="pHash threshold" />
          <span className="mono w-14 tabular-nums">{t} bits</span>
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-faint" />}
        </label>
        <span className="text-xs text-faint">Lower = stricter. Default {data?.default_threshold ?? 8}. Changing the slider only changes this view; report.csv uses the default.</span>
        {data && (
          <span className="ml-auto text-xs text-muted">
            {data.counts.pixels} identical-pixel · {data.counts.phash} perceptual · {data.counts.video_keyframes} video
          </span>
        )}
      </div>
      {isLoading ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data || data.clusters.length === 0 ? (
        <div className="panel"><EmptyState title="No duplicate clusters" body="Nothing is within the threshold. Byte-identical files are already refused at import." /></div>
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
  const zone = useDisplayZone();
  return (
    <div className="panel p-4">
      <div className="mb-3 flex items-center gap-2 text-[13px]">
        <span className="chip bg-warn/15 text-warn">{METHOD[c.method]?.label ?? c.method}</span>
        <span className="font-medium">{c.members.length} items</span>
        <span className="text-xs text-faint">{METHOD[c.method]?.help}</span>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1">
        {c.members.map((m) => (
          <button key={m.evidence_id} onClick={() => open(m.evidence_id)} className={`w-48 shrink-0 overflow-hidden rounded-md border text-left hover:border-accent/60 ${m.evidence_id === c.reference_id ? "border-accent/50" : "border-line"}`}>
            <Thumb id={m.evidence_id} kind={m.kind} hasThumb className="aspect-[4/3] w-full" />
            <div className="space-y-0.5 p-2 text-[11px]">
              <div className="truncate text-[12px] font-medium" title={m.original_name}>{m.original_name}</div>
              <div className="flex items-center gap-1 text-muted">
                {m.evidence_id === c.reference_id ? (
                  <span className="flex items-center gap-1 text-accent"><Star className="h-3 w-3" /> reference</span>
                ) : c.method === "video_keyframes" ? (
                  <span>{m.match_fraction != null ? `${Math.round(m.match_fraction * 100)} % frames match` : "linked via another member"}</span>
                ) : (
                  <span>distance {m.distance} bit{m.distance === 1 ? "" : "s"}</span>
                )}
              </div>
              <div className="text-faint">
                {m.width ? `${m.width}×${m.height}` : ""} {m.duration != null ? `· ${formatDuration(m.duration)}` : ""} · {formatBytes(m.size)}
              </div>
              <div className="truncate text-faint">{m.capture_time_utc ? formatTime(m.capture_time_utc, zone, { seconds: false }) : "no capture time"}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

// --- stats tables -----------------------------------------------------------------------------

const yesNo = (v: boolean | null | undefined, warnIfTrue = false) =>
  v == null ? <span className="text-faint">—</span> : v ? <span className={warnIfTrue ? "text-warn" : "text-ok"}>yes</span> : <span className="text-muted">no</span>;

function useStatRows(kind: "images" | "videos") {
  return useQuery({ queryKey: ["analysis", kind], queryFn: () => get<StatRow[]>(`/api/analysis/${kind}`) });
}

function ImageStats() {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const { data, isLoading, error, refetch } = useStatRows("images");
  const cols: Column<StatRow>[] = [
    { key: "evidence_id", label: "#", className: "tabular-nums text-faint" },
    { key: "original_name", label: "File", className: "max-w-56 truncate font-medium" },
    { key: "size", label: "Size", render: (r) => formatBytes(r.size), className: "tabular-nums" },
    { key: "dims", label: "Dimensions", value: (r) => (r.width ?? 0) * (r.height ?? 0), render: (r) => (r.width ? `${r.width}×${r.height}` : "—") },
    { key: "camera", label: "Make / model", value: (r) => [r.make, r.model].filter(Boolean).join(" ") || null, render: (r) => [r.make, r.model].filter(Boolean).join(" ") || "—" },
    { key: "software", label: "Software", render: (r) => r.software ?? "—" },
    { key: "capture_time_utc", label: "Captured", className: "mono whitespace-nowrap", render: (r) => <span className={r.capture_time_weak ? "text-warn" : ""}>{r.capture_time_utc ? formatTime(r.capture_time_utc, zone) : "—"}</span> },
    { key: "capture_time_source", label: "Time source", className: "max-w-48 truncate text-muted", render: (r) => <span title={r.capture_time_source ?? ""}>{r.capture_time_source ?? "—"}</span> },
    { key: "has_gps", label: "GPS", render: (r) => yesNo(r.has_gps) },
    { key: "has_exif", label: "EXIF", render: (r) => yesNo(r.has_exif) },
    { key: "metadata_stripped", label: "Stripped", title: "No EXIF/XMP/IPTC at all in a JPEG/HEIC/WebP — indicator of platform re-encode or removal", render: (r) => yesNo(r.metadata_stripped, true) },
    { key: "jpeg_quality", label: "JPEG Q", title: "Estimated from the luminance quantisation table (IJG scale)", className: "tabular-nums", render: (r) => r.jpeg_quality ?? "—" },
    { key: "thumb_mismatch", label: "Thumb mismatch", title: "Embedded EXIF thumbnail differs from the main image — indicator of editing", render: (r) => (r.thumb_mismatch == null ? <span className="text-faint">no thumb</span> : yesNo(r.thumb_mismatch, true)) },
  ];
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <DataTable
      rows={data ?? []}
      columns={cols}
      rowKey={(r) => r.evidence_id}
      onRowClick={(r) => open(r.evidence_id)}
      empty="No analysed images"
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
    { key: "original_name", label: "File", className: "max-w-56 truncate font-medium" },
    { key: "duration", label: "Duration", className: "mono", render: (r) => formatDuration(r.duration, true) },
    { key: "fps", label: "FPS", className: "tabular-nums", render: (r) => r.fps ?? "—" },
    { key: "codec", label: "Codec", render: (r) => r.codec ?? "—" },
    { key: "res", label: "Resolution", value: (r) => (r.width ?? 0) * (r.height ?? 0), render: (r) => (r.width ? `${r.width}×${r.height}` : "—") },
    { key: "rotation", label: "Rotation", render: (r) => (r.rotation != null ? `${r.rotation}°` : "—") },
    { key: "capture_time_utc", label: "creation_time / captured", className: "mono whitespace-nowrap", render: (r) => <span className={r.capture_time_weak ? "text-warn" : ""}>{r.capture_time_utc ? formatTime(r.capture_time_utc, zone) : "—"}</span> },
    { key: "encoder", label: "Encoder", className: "max-w-40 truncate", render: (r) => r.encoder ?? "—" },
    { key: "audio", label: "Audio", value: (r) => r.audio_codec, render: (r) => (r.audio_codec ? `${r.audio_codec} · ${r.audio_channels ?? "?"}ch · ${r.sample_rate ?? "?"} Hz` : "none") },
    { key: "keyframes", label: "Keyframes", className: "tabular-nums", render: (r) => r.keyframes ?? "—" },
    { key: "has_gps", label: "GPS", render: (r) => yesNo(r.has_gps) },
  ];
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <DataTable
      rows={data ?? []}
      columns={cols}
      rowKey={(r) => r.evidence_id}
      onRowClick={(r) => open(r.evidence_id)}
      empty="No analysed videos"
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
  if (pts.length === 0) return <div className="panel"><EmptyState title="No GPS-tagged evidence" body="None of the analysed files contain location metadata." /></div>;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_460px]">
      <GpsMap points={pts} onSelect={open} focus={focus} className="h-[560px]" />
      <div className="panel max-h-[560px] overflow-auto">
        <table className="w-full text-left text-xs" data-testid="gps-table">
          <thead className="sticky top-0 bg-panel-2 text-[11px] text-faint">
            <tr><th className="px-3 py-2 font-medium">File</th><th className="px-3 py-2 font-medium">Lat, lon</th><th className="px-3 py-2 font-medium">Captured</th></tr>
          </thead>
          <tbody>
            {pts.map((p) => (
              <tr key={p.evidence_id} className="cursor-pointer border-t border-line hover:bg-raised" onClick={() => setFocus(p)} onDoubleClick={() => open(p.evidence_id)} title="Click to show on the map, double-click for details">
                <td className="max-w-40 truncate px-3 py-1.5 font-medium">{p.original_name}</td>
                <td className="mono px-3 py-1.5 whitespace-nowrap">{p.lat.toFixed(6)}, {p.lon.toFixed(6)}</td>
                <td className="mono px-3 py-1.5 whitespace-nowrap text-muted">{p.capture_time_utc ? formatTime(p.capture_time_utc, zone, { seconds: false }) : "—"}</td>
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
      const r = await fetch("/api/analysis/files/summary.md");
      if (!r.ok) throw new Error((await r.json()).detail ?? r.statusText);
      return r.text();
    },
    enabled: open,
  });
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="fixed top-[5%] left-1/2 z-50 flex max-h-[90vh] w-[min(900px,94vw)] -translate-x-1/2 flex-col rounded-xl border border-line-strong bg-panel shadow-2xl" aria-describedby={undefined}>
          <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-5">
            <Dialog.Title className="flex-1 text-[15px] font-semibold">summary.md</Dialog.Title>
            <a className="btn btn-sm" href="/api/analysis/files/summary.md" download><Download className="h-3.5 w-3.5" /> Download</a>
            <Dialog.Close className="text-faint hover:text-fg" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="markdown overflow-y-auto p-6" data-testid="summary-md">
            {isLoading ? <Loading /> : error ? <ErrorState error={error} /> : <Markdown remarkPlugins={[remarkGfm]}>{data ?? ""}</Markdown>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
