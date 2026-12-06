import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers, Maximize2, ScanSearch, Sparkles, X } from "lucide-react";
import { get } from "@/lib/api";
import { useUi } from "@/lib/stores";
import { plural } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { Thumb } from "@/components/evidence";
import { ScanBar, type ScanStatusBase } from "@/features/texts/ScanBar";
import { BoxedThumb } from "@/features/texts/BoxedThumb";
import type { DetectionBox } from "@/features/viewer/types";

interface ObjectsStatus extends ScanStatusBase {
  model: { name: string; available: boolean; runtime?: string; sha256?: string; labels: number };
  min_confidence: number;
  method: string;
}

interface LabelRow {
  label: string;
  detections: number;
  items: number;
}

interface ItemRow {
  evidence_id: number;
  name: string;
  kind: string;
  count: number;
  best: DetectionBox;
  labels: string[];
  boxes: DetectionBox[];
  frames: number[];
}

interface SimilarRow {
  evidence_id: number;
  name: string;
  kind: string;
  phash_distance: number;
  label_overlap: number;
  shared_labels: string[];
  score: number;
}

interface SimilarResponse {
  items: SimilarRow[];
  labels?: string[];
  method: string;
  problem?: string;
}

export function ObjectsPage() {
  const [minConf, setMinConf] = useState(0.4);
  const [label, setLabel] = useState("");
  const [similarTo, setSimilarTo] = useState<ItemRow | null>(null);
  const status = useQuery({ queryKey: ["objects-status"], queryFn: () => get<ObjectsStatus>("/api/objects/status") });
  const labels = useQuery({
    queryKey: ["objects-labels", minConf],
    queryFn: () => get<{ labels: LabelRow[] }>(`/api/objects/labels?min_conf=${minConf}`),
    placeholderData: (p) => p,
  });
  const items = useQuery({
    queryKey: ["objects-items", label, minConf],
    queryFn: () => get<{ items: ItemRow[]; method: string }>(`/api/objects/items?${new URLSearchParams({ label, min_conf: String(minConf) })}`),
    placeholderData: (p) => p,
  });
  const total = labels.data?.labels.reduce((n, l) => n + l.detections, 0) ?? 0;
  const st = status.data;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Objects" subtitle="Things the object detector found in images and sampled video frames. Every box is an indicator with the model's confidence — check it by eye." />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
        {st ? (
          <ScanBar
            kind="objects"
            status={st}
            detail={`${st.model.name} (COCO, ${st.model.labels} labels) · ${st.model.runtime ?? ""} CPU · keeps boxes ≥ ${Math.round(st.min_confidence * 100)}% · videos every ${st.sample.every_s} s`}
          />
        ) : status.isError ? (
          <ErrorState error={status.error} onRetry={() => status.refetch()} />
        ) : null}

        <div className="flex items-center gap-4 text-xs text-muted">
          <label className="flex items-center gap-2">
            Show boxes with confidence ≥
            <input
              type="range"
              min={0.25}
              max={0.95}
              step={0.05}
              value={minConf}
              onChange={(e) => setMinConf(Number(e.target.value))}
              className="w-44 accent-[var(--color-accent)]"
              aria-label="Minimum confidence"
              data-testid="min-conf"
            />
            <span className="mono w-9 text-fg">{Math.round(minConf * 100)}%</span>
          </label>
          <span className="text-faint">{st?.method}</span>
        </div>

        <div className="flex min-h-0 flex-1 gap-4">
          <nav className="w-52 shrink-0 overflow-y-auto" aria-label="Labels" data-testid="label-list">
            <LabelButton active={label === ""} onClick={() => setLabel("")} name="All objects" a={labels.data?.labels.length ?? 0} b={total} unitA="labels" />
            {labels.data?.labels.map((l) => (
              <LabelButton key={l.label} active={label === l.label} onClick={() => setLabel(l.label)} name={l.label} a={l.items} b={l.detections} unitA="items" />
            ))}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto">
            {items.isError ? (
              <ErrorState error={items.error} onRetry={() => items.refetch()} />
            ) : !items.data ? (
              <Loading />
            ) : items.data.items.length === 0 ? (
              <EmptyState
                icon={<ScanSearch className="h-6 w-6" />}
                title={label ? `No “${label}” at ${Math.round(minConf * 100)}% or more` : "No objects found yet"}
                body={st && st.coverage.scanned < st.coverage.total ? "Some images and videos have not been scanned — use the button above." : "Lower the confidence to see weaker detections."}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3" data-testid="object-grid">
                {items.data.items.map((it) => (
                  <ItemCard key={it.evidence_id} it={it} label={label} onSimilar={() => setSimilarTo(it)} />
                ))}
              </div>
            )}
          </div>
          {similarTo && <SimilarPanel item={similarTo} minConf={minConf} onClose={() => setSimilarTo(null)} />}
        </div>
      </div>
    </div>
  );
}

function LabelButton({ active, onClick, name, a, b, unitA }: { active: boolean; onClick: () => void; name: string; a: number; b: number; unitA: string }) {
  return (
    <button
      className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] ${active ? "bg-accent/10 text-accent" : "text-fg hover:bg-raised"}`}
      onClick={onClick}
      aria-pressed={active}
    >
      <span className="min-w-0 flex-1 truncate capitalize">{name}</span>
      <span className="text-[11px] tabular-nums text-faint" title={`${a} ${unitA} · ${b} boxes`}>
        {a} · {b}
      </span>
    </button>
  );
}

function ItemCard({ it, label, onSimilar }: { it: ItemRow; label: string; onSimilar: () => void }) {
  const openViewer = useUi((s) => s.openViewer);
  const openEvidence = useUi((s) => s.setOpenEvidence);
  const b = it.best;
  const shown = label ? it.boxes.filter((x) => x.label === label) : it.boxes;
  const open = () => openViewer({ id: it.evidence_id, frame: b.frame_index, overlay: "objects" });
  return (
    <div className="panel overflow-hidden" data-testid="object-card">
      <button className="block w-full" onClick={open} aria-label={`Open ${it.name} in the viewer`}>
        <BoxedThumb
          evidenceId={it.evidence_id}
          kind={it.kind}
          frameIndex={b.frame_index}
          width={b.width}
          height={b.height}
          boxes={shown.map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h, label: `${d.label} ${Math.round(d.confidence * 100)}%` }))}
          className="max-h-56 w-full"
        />
      </button>
      <div className="p-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-medium" title={it.name}>
            {it.name}
          </span>
          <span className="chip border border-warn/30 bg-warn/5 text-warn" title="Indicator: the detector's confidence for its best box">
            {b.label} {Math.round(b.confidence * 100)}%
          </span>
        </div>
        <div className="mt-1 text-[11px] text-faint">
          {plural(it.count, "box", "boxes")}
          {it.kind === "video" && it.frames.length > 0 && ` on ${plural(it.frames.length, "sampled frame")} · best at frame ${(b.frame_index ?? 0) + 1}`}
          {it.labels.length > 1 && ` · ${it.labels.join(", ")}`}
        </div>
        <div className="mt-2 flex gap-1.5">
          <button className="btn btn-sm" onClick={open}>
            <Maximize2 className="h-3.5 w-3.5" /> Viewer
          </button>
          <button className="btn btn-sm btn-ghost whitespace-nowrap" onClick={onSimilar} data-testid="similar-button" title="Find similar scenes (pHash + shared labels)">
            <Sparkles className="h-3.5 w-3.5" /> Similar
          </button>
          <button className="btn btn-sm btn-ghost ml-auto" onClick={() => openEvidence(it.evidence_id)}>
            Details
          </button>
        </div>
      </div>
    </div>
  );
}

function SimilarPanel({ item, minConf, onClose }: { item: ItemRow; minConf: number; onClose: () => void }) {
  const openViewer = useUi((s) => s.openViewer);
  const q = useQuery({
    queryKey: ["objects-similar", item.evidence_id, minConf],
    queryFn: () => get<SimilarResponse>(`/api/objects/similar/${item.evidence_id}?min_conf=${minConf}`),
  });
  const ev = useQuery({ queryKey: ["evidence-list-thumbs"], queryFn: () => get<{ items: { id: number; has_thumb: boolean }[] }>("/api/evidence?limit=500"), staleTime: 30_000 });
  const thumbs = new Map((ev.data?.items ?? []).map((e) => [e.id, e.has_thumb]));
  return (
    <aside className="panel flex w-80 shrink-0 flex-col overflow-hidden" data-testid="similar-panel">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <Layers className="h-4 w-4 text-accent" />
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold">Similar to {item.name}</h2>
        <button className="btn btn-ghost btn-sm h-6 px-1.5" onClick={onClose} aria-label="Close similar scenes">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="border-b border-line px-3 py-2 text-[11px] leading-relaxed text-warn">{q.data?.method ?? "Indicator"}</p>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {q.isError ? (
          <ErrorState error={q.error} />
        ) : !q.data ? (
          <Loading />
        ) : q.data.problem ? (
          <div className="p-2 text-xs text-muted">{q.data.problem}</div>
        ) : q.data.items.length === 0 ? (
          <div className="p-2 text-xs text-muted">No other images or videos to compare with.</div>
        ) : (
          q.data.items.map((s) => (
            <button key={s.evidence_id} className="mb-1.5 flex w-full gap-2 rounded-md p-1.5 text-left hover:bg-raised" onClick={() => openViewer({ id: s.evidence_id, overlay: "objects" })} data-testid="similar-item">
              <Thumb id={s.evidence_id} kind={s.kind} hasThumb={thumbs.get(s.evidence_id) ?? false} className="h-14 w-20 shrink-0 rounded" />
              <span className="min-w-0 flex-1 text-xs">
                <span className="block truncate font-medium">{s.name}</span>
                <span className="mono block text-[11px] text-accent">score {s.score.toFixed(2)}</span>
                <span className="block text-[11px] text-faint">
                  pHash distance {s.phash_distance}/64 · labels {Math.round(s.label_overlap * 100)}%{s.shared_labels.length ? ` (${s.shared_labels.join(", ")})` : ""}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}
