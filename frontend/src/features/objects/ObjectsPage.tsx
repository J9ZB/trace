import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Images, Layers, Maximize2, ScanSearch, Sparkles, X } from "lucide-react";
import { get } from "@/lib/api";
import { useUi } from "@/lib/stores";
import { plural } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { Thumb } from "@/components/evidence";
import { PinButton } from "@/features/pinned/PinButton";
import { ScanBar, type ScanStatusBase } from "@/features/texts/ScanBar";
import { BoxedThumb } from "@/features/texts/BoxedThumb";
import type { DetectionBox } from "@/features/viewer/types";
import { tr, tx } from "@/lib/i18n";
import { objectName } from "@/lib/objects";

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
  const [chosen, setChosen] = useState<string[]>([]);
  const [every, setEvery] = useState(false);
  const toggle = (l: string) => setChosen((o) => (o.includes(l) ? o.filter((x) => x !== l) : [...o, l]));
  const [similarTo, setSimilarTo] = useState<ItemRow | null>(null);
  const status = useQuery({ queryKey: ["objects-status"], queryFn: () => get<ObjectsStatus>("/api/objects/status") });
  const labels = useQuery({
    queryKey: ["objects-labels", minConf],
    queryFn: () => get<{ labels: LabelRow[] }>(`/api/objects/labels?min_conf=${minConf}`),
    placeholderData: (p) => p,
  });
  const items = useQuery({
    queryKey: ["objects-items", chosen, every, minConf],
    queryFn: () => get<{ items: ItemRow[]; method: string }>(`/api/objects/items?${new URLSearchParams({ label: chosen.join(), every: String(every), min_conf: String(minConf) })}`),
    placeholderData: (p) => p,
  });
  const total = labels.data?.labels.reduce((n, l) => n + l.detections, 0) ?? 0;
  const st = status.data;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={tr("Objects")} subtitle={tr("Cars, people, animals and other things found in your pictures and videos. The computer can be wrong, so check the results yourself.")} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
        {st ? (
          <ScanBar
            kind="objects"
            status={st}
            detail={tr("{0} (COCO, {1} labels) · {2} CPU · keeps boxes from {3} % · videos every {4} s", st.model.name, st.model.labels, st.model.runtime ?? "", Math.round(st.min_confidence * 100), st.sample.every_s)}
          />
        ) : status.isError ? (
          <ErrorState error={status.error} onRetry={() => status.refetch()} />
        ) : null}

        <div className="flex items-center gap-4 text-xs text-muted">
          <label className="flex items-center gap-2">
            {tr("Minimum confidence")}
            <input
              type="range"
              min={0.25}
              max={0.95}
              step={0.05}
              value={minConf}
              onChange={(e) => setMinConf(Number(e.target.value))}
              className="w-44 accent-[var(--color-accent)]"
              aria-label={tr("Minimum confidence")}
              data-testid="min-conf"
            />
            <span className="mono w-9 text-fg">{Math.round(minConf * 100)}%</span>
          </label>
          <span className="text-faint">{st?.method}</span>
        </div>

        <div className="flex min-h-0 flex-1 gap-4">
          <nav className="w-52 shrink-0 overflow-y-auto" aria-label={tr("Labels")} data-testid="label-list">
            {chosen.length > 1 && (
              <div className="mb-2 flex gap-1" role="group" aria-label={tr("How to combine the objects")}>
                {([[false, tr("Any of them")], [true, tr("All together")]] as const).map(([v, l]) => <button key={l} className={`btn btn-sm flex-1 px-1 ${every === v ? "border-accent/50 text-accent" : "btn-ghost"}`} aria-pressed={every === v} onClick={() => setEvery(v)}>{l}</button>)}
              </div>
            )}
            <LabelButton active={!chosen.length} onClick={() => setChosen([])} name={tr("All objects")} a={labels.data?.labels.length ?? 0} b={total} unitA={tr("labels")} />
            {labels.data?.labels.map((l) => (
              <LabelButton key={l.label} active={chosen.includes(l.label)} onClick={() => toggle(l.label)} name={objectName(l.label)} a={l.items} b={l.detections} unitA={tr("items")} />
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
                title={chosen.length ? tr("No “{0}” at {1}% or more", chosen.map(objectName).join(", "), Math.round(minConf * 100)) : tr("No objects found yet")}
                body={chosen.length > 1 && every ? tr("No single file shows all of these together.") : st && st.coverage.scanned < st.coverage.total ? tr("Some pictures and videos are not scanned yet. Use the button above.") : tr("Lower the confidence to see weaker detections.")}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3" data-testid="object-grid">
                {items.data.items.map((it) => (
                  <ItemCard key={it.evidence_id} it={it} chosen={chosen} onSimilar={() => setSimilarTo(it)} />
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
      className={`mb-0.5 flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-start text-[13px] ${active ? "bg-accent/10 text-accent" : "text-fg hover:bg-raised"}`}
      onClick={onClick}
      aria-pressed={active}
    >
      <span className="min-w-0 flex-1 truncate capitalize">{name}</span>
      <span className="text-xs tabular-nums text-faint" title={tr("{0} {1} · {2} boxes", a, unitA, b)}>
        {a} · {b}
      </span>
    </button>
  );
}

function ItemCard({ it, chosen, onSimilar }: { it: ItemRow; chosen: string[]; onSimilar: () => void }) {
  const openViewer = useUi((s) => s.openViewer);
  const openEvidence = useUi((s) => s.setOpenEvidence);
  const b = it.best;
  const shown = chosen.length ? it.boxes.filter((x) => chosen.includes(x.label)) : it.boxes;
  const setReverse = useUi((s) => s.setReverse);
  const frame = it.kind === "video" ? b.frame_index : null;
  const open = () => openViewer({ id: it.evidence_id, frame: b.frame_index, overlay: "objects" });
  return (
    <div className="panel overflow-hidden" data-testid="object-card">
      <button className="block w-full" onClick={open} aria-label={tr("Open {0} in the viewer", it.name)}>
        <BoxedThumb
          evidenceId={it.evidence_id}
          kind={it.kind}
          frameIndex={b.frame_index}
          width={b.width}
          height={b.height}
          boxes={shown.map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h, label: `${objectName(d.label)} ${Math.round(d.confidence * 100)}%` }))}
          className="max-h-56 w-full"
        />
      </button>
      <div className="p-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-medium" title={it.name}>
            {it.name}
          </span>
          <span className="chip border border-warn/30 bg-warn/5 text-warn" title={tr("How sure the computer is (indicator)")}>
            {objectName(b.label)} {Math.round(b.confidence * 100)}%
          </span>
        </div>
        <div className="mt-1 text-xs text-faint">
          {plural(it.count, "box", "boxes")}
          {it.kind === "video" && it.frames.length > 0 && tr(" on {0} · best at frame {1}", plural(it.frames.length, "sampled frame"), (b.frame_index ?? 0) + 1)}
          {it.labels.length > 1 && ` · ${it.labels.map(objectName).join(", ")}`}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button className="btn btn-sm" onClick={open}>
            <Maximize2 className="h-3.5 w-3.5" />{tr(" Viewer")}
          </button>
          <button className="btn btn-sm btn-ghost whitespace-nowrap" onClick={onSimilar} data-testid="similar-button" title={tr("Find similar pictures")}>
            <Sparkles className="h-3.5 w-3.5" />{tr(" Similar")}
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => setReverse({ id: it.evidence_id, frame, crop: [b.x / b.width, b.y / b.height, b.w / b.width, b.h / b.height] })} aria-label={tr("Search the web for this {0}", objectName(b.label))} title={tr("Search the web for this {0}", objectName(b.label))} data-testid="object-reverse">
            <Images className="h-3.5 w-3.5" />
          </button>
          <PinButton small kind="evidence" id={it.evidence_id} frame={frame} />
          <button className="btn btn-sm btn-ghost ms-auto" onClick={() => openEvidence(it.evidence_id)}>
            {tr("Details")}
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
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{tx("Similar to {0}", item.name)}</h2>
        <button className="btn btn-ghost btn-sm h-6 px-1.5" onClick={onClose} aria-label={tr("Close similar pictures")}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="border-b border-line px-3 py-2 text-xs leading-relaxed text-warn">{q.data?.method ?? tr("Indicator")}</p>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {q.isError ? (
          <ErrorState error={q.error} />
        ) : !q.data ? (
          <Loading />
        ) : q.data.problem ? (
          <div className="p-2 text-xs text-muted">{q.data.problem}</div>
        ) : q.data.items.length === 0 ? (
          <div className="p-2 text-xs text-muted">{tr("No other images or videos to compare with.")}</div>
        ) : (
          q.data.items.map((s) => (
            <button key={s.evidence_id} className="mb-1.5 flex w-full gap-2 rounded-md p-1.5 text-start hover:bg-raised" onClick={() => openViewer({ id: s.evidence_id, overlay: "objects" })} data-testid="similar-item">
              <Thumb id={s.evidence_id} kind={s.kind} hasThumb={thumbs.get(s.evidence_id) ?? false} className="h-14 w-20 shrink-0 rounded" />
              <span className="min-w-0 flex-1 text-xs">
                <span className="block truncate font-medium">{s.name}</span>
                <span className="mono block text-xs text-accent">{tx("score {0}", s.score.toFixed(2))}</span>
                <span className="block text-xs text-faint">
                  {tx("pHash distance {0}/64 · labels {1}%{2}", s.phash_distance, Math.round(s.label_overlap * 100), s.shared_labels.length ? ` (${s.shared_labels.map(objectName).join(", ")})` : "")}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}
