import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Camera, FileText, Globe, Hash, Mail, Maximize2, MessageSquare, Phone, Search, StickyNote, Car, X } from "lucide-react";
import { get, put } from "@/lib/api";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { formatDuration } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { Thumb } from "@/components/evidence";
import { ScanBar, type ScanStatusBase } from "./ScanBar";
import { BoxedThumb } from "./BoxedThumb";
import type { OcrWord } from "@/features/viewer/types";

interface TextsStatus extends ScanStatusBase {
  languages: string[];
  available_languages: string[];
  tesseract: string;
}

interface Segment {
  text: string;
  hit: boolean;
}

interface SearchResult {
  key: string;
  kind: "ocr" | "post" | "note" | "capture";
  title: string;
  rank: number;
  snippet: Segment[];
  title_snippet: Segment[];
  evidence_id?: number | null;
  frame_index?: number | null;
  frame_ms?: number | null;
  confidence?: number;
  lang?: string;
  width?: number;
  height?: number;
  boxes?: OcrWord[];
  method?: string;
  post_id?: number;
  platform?: string;
  capture_id?: number;
  url?: string;
  account_id?: number;
  timeline_event_id?: number;
}

interface SearchResponse {
  query: string;
  terms: string[];
  results: SearchResult[];
  total: number;
  index: { docs: number; built_at: string };
  error?: string;
}

interface EntityItem {
  value: string;
  count: number;
  docs: string[];
}

interface EntitiesResponse {
  entities: Record<string, { label: string; items: EntityItem[]; note?: string }>;
  documents: number;
  method: string;
}

interface TagsResponse {
  hashtags: { value: string; count: number }[];
  mentions: { value: string; count: number }[];
  posts: number;
}

const KIND_FILTERS: { id: string; label: string }[] = [
  { id: "", label: "Everything" },
  { id: "ocr", label: "Text in images" },
  { id: "post", label: "Posts" },
  { id: "note", label: "Notes" },
  { id: "capture", label: "Captured pages" },
];

const KIND_META: Record<SearchResult["kind"], { label: string; icon: typeof FileText }> = {
  ocr: { label: "OCR", icon: FileText },
  post: { label: "Post", icon: MessageSquare },
  note: { label: "Note", icon: StickyNote },
  capture: { label: "Captured page", icon: Camera },
};

const ENTITY_ICON: Record<string, typeof Globe> = { url: Globe, email: Mail, phone: Phone, handle: AtSign, hashtag: Hash, plate: Car };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function TextsPage() {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const query = useDebounced(q.trim(), 250);
  const status = useQuery({ queryKey: ["texts-status"], queryFn: () => get<TextsStatus>("/api/texts/status") });
  const results = useQuery({
    queryKey: ["text-search", query, kind],
    queryFn: () => get<SearchResponse>(`/api/texts/search?${new URLSearchParams({ q: query, kinds: kind, limit: "100" })}`),
    enabled: query.length > 0,
    placeholderData: (prev) => prev,
  });
  const searchFor = (value: string) => setQ(/\s/.test(value) ? `"${value}"` : value);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Texts" subtitle="Search text read from images and video frames (OCR), post text, notes and captured pages — English and Arabic" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
        {status.data ? (
          <ScanBar
            kind="ocr"
            status={status.data}
            detail={
              <span className="flex items-center gap-2">
                Tesseract {status.data.tesseract || "?"} · videos sampled every {status.data.sample.every_s} s (max {status.data.sample.max_frames} frames) ·
                <Languages status={status.data} />
              </span>
            }
          />
        ) : status.isError ? (
          <ErrorState error={status.error} onRetry={() => status.refetch()} />
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[18rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-faint" />
            <input
              className="input h-10 w-full pr-9 pl-9 text-sm"
              placeholder='Search — words match from the start ("harb" finds harbour); use "quotes" for an exact phrase'
              value={q}
              dir="auto"
              autoFocus
              onChange={(e) => setQ(e.target.value)}
              data-testid="text-search"
            />
            {q && (
              <button className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-faint hover:text-fg" onClick={() => setQ("")} aria-label="Clear search">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex gap-1" role="group" aria-label="What to search">
            {KIND_FILTERS.map((k) => (
              <button key={k.id} className={`btn btn-sm ${kind === k.id ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setKind(k.id)} aria-pressed={kind === k.id}>
                {k.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 gap-4">
          <div className="min-w-0 flex-1 overflow-y-auto pr-1" data-testid="search-results">
            {!query ? (
              <EmptyState
                icon={<Search className="h-6 w-6" />}
                title="Type to search"
                body={
                  <>
                    Searches every word read by OCR, every post, every note and every captured page. Arabic matches with or without short vowels, and <bdi dir="rtl">أ إ آ</bdi>, <bdi dir="rtl">ى ي</bdi> and{" "}
                    <bdi dir="rtl">ة ه</bdi> count as the same letter.
                  </>
                }
              />
            ) : results.isError ? (
              <ErrorState error={results.error} onRetry={() => results.refetch()} />
            ) : !results.data ? (
              <Loading label="Searching…" />
            ) : results.data.error ? (
              <ErrorState error={`That search could not be read: ${results.data.error}`} />
            ) : results.data.results.length === 0 ? (
              <EmptyState icon={<Search className="h-6 w-6" />} title={`Nothing found for “${results.data.query}”`} body={`${plural(results.data.index.docs, "document")} searched.`} />
            ) : (
              <>
                <div className="mb-2 text-xs text-muted" data-testid="result-count">
                  {results.data.total > results.data.results.length ? `Showing the best ${results.data.results.length} of ${results.data.total}` : plural(results.data.total, "result")} ·{" "}
                  {plural(results.data.index.docs, "document")} searched
                </div>
                <div className={`flex flex-col gap-2 transition-opacity ${results.isPlaceholderData ? "pointer-events-none opacity-50" : ""}`} aria-busy={results.isPlaceholderData}>
                  {results.data.results.map((r) => (
                    <ResultCard key={r.key} r={r} />
                  ))}
                </div>
              </>
            )}
          </div>
          <aside className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto">
            <EntitiesPanel onPick={searchFor} />
            <TagCloud onPick={searchFor} />
          </aside>
        </div>
      </div>
    </div>
  );
}

function Languages({ status }: { status: TextsStatus }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<string[]>(status.languages);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => put<{ languages: string[] }>("/api/texts/settings", { languages: sel }),
    onSuccess: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["texts-status"] });
      toast.success("OCR languages saved", "Items read with other languages show as “older settings” until you run OCR again.");
    },
    onError: (e) => toast.error("Could not save languages", errorMessage(e)),
  });
  return (
    <span className="relative">
      <button className="text-accent hover:underline" onClick={() => (setSel(status.languages), setOpen((o) => !o))} data-testid="ocr-languages">
        languages {status.languages.join(" + ")}
      </button>
      {open && (
        <div className="absolute top-6 left-0 z-20 w-56 rounded-md border border-line bg-panel-2 p-3 text-xs text-fg shadow-xl">
          <div className="mb-2 font-medium">OCR languages</div>
          {status.available_languages.map((l) => (
            <label key={l} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" className="accent-[var(--color-accent)]" checked={sel.includes(l)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, l] : s.filter((x) => x !== l)))} />
              <span className="mono">{l}</span>
              <span className="text-faint">{LANG_NAMES[l] ?? ""}</span>
            </label>
          ))}
          <div className="mt-2 text-faint">More languages: put their .traineddata in tools\tessdata.</div>
          <div className="mt-2 flex justify-end gap-2">
            <button className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={!sel.length || save.isPending} onClick={() => save.mutate()}>
              Save
            </button>
          </div>
        </div>
      )}
    </span>
  );
}

const LANG_NAMES: Record<string, string> = { eng: "English", ara: "Arabic", fas: "Persian", urd: "Urdu", fra: "French", deu: "German", spa: "Spanish", tur: "Turkish", rus: "Russian" };

function Snippet({ segs, className = "" }: { segs: Segment[]; className?: string }) {
  return (
    <span className={className} dir="auto">
      {segs.map((s, i) =>
        s.hit ? (
          <mark key={i} className="rounded-sm bg-yellow-400/25 px-0.5 text-yellow-200">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </span>
  );
}

function ResultCard({ r }: { r: SearchResult }) {
  const openViewer = useUi((s) => s.openViewer);
  const openEvidence = useUi((s) => s.setOpenEvidence);
  const openPost = useUi((s) => s.setOpenPost);
  const navigate = useNavigate();
  const meta = KIND_META[r.kind];
  const Icon = meta.icon;
  const ev = useQuery({
    queryKey: ["evidence", r.evidence_id],
    queryFn: () => get<{ kind: string; has_thumb: boolean; original_name: string }>(`/api/evidence/${r.evidence_id}`),
    enabled: !!r.evidence_id,
    staleTime: 60_000,
  });
  const boxes = useMemo(() => (r.boxes ?? []).map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, hit: b.hit })), [r.boxes]);
  const hits = boxes.filter((b) => b.hit).length;

  const open = () => {
    if (r.kind === "ocr" && r.evidence_id) openViewer({ id: r.evidence_id, frame: r.frame_index ?? null, overlay: "ocr" });
    else if (r.post_id) openPost(r.post_id);
    else if (r.evidence_id) openEvidence(r.evidence_id);
    else if (r.account_id) navigate("/session");
    else if (r.timeline_event_id) navigate("/timeline");
  };

  return (
    <div className="panel flex gap-3 p-3 hover:border-line-strong" data-testid="search-result" data-kind={r.kind}>
      <button className="w-44 shrink-0 self-start overflow-hidden rounded-md border border-line" onClick={open} aria-label={`Open ${r.title || meta.label}`}>
        {r.kind === "ocr" && r.evidence_id && r.width && r.height && ev.data ? (
          <BoxedThumb evidenceId={r.evidence_id} kind={ev.data.kind} frameIndex={r.frame_index ?? null} width={r.width} height={r.height} boxes={boxes} />
        ) : r.evidence_id && ev.data ? (
          <Thumb id={r.evidence_id} kind={ev.data.kind} hasThumb={ev.data.has_thumb} className="h-28 w-full" />
        ) : (
          <div className="flex h-28 items-center justify-center bg-raised text-faint">
            <Icon className="h-7 w-7" />
          </div>
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs">
          <span className="chip bg-raised text-muted">
            <Icon className="h-3 w-3" /> {meta.label}
            {r.platform ? ` · ${r.platform}` : ""}
          </span>
          <span className="truncate font-medium text-fg" dir="auto">
            {r.title_snippet.length ? <Snippet segs={r.title_snippet} /> : r.title || "Untitled"}
          </span>
          {r.frame_ms !== null && r.frame_ms !== undefined && (
            <span className="mono shrink-0 text-faint">
              frame {(r.frame_index ?? 0) + 1} · {formatDuration(r.frame_ms / 1000, true)}
            </span>
          )}
        </div>
        <p className="mt-1.5 line-clamp-3 text-[13px] leading-relaxed text-muted">
          <Snippet segs={r.snippet} />
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-faint">
          {r.kind === "ocr" && (
            <span className="chip border border-warn/30 bg-warn/5 text-warn" title={r.method}>
              Indicator · OCR {r.lang} · confidence {r.confidence}%{hits ? ` · ${plural(hits, "matching word")}` : ""}
            </span>
          )}
          {r.url && <span className="mono truncate">{r.url}</span>}
          <span className="ml-auto flex gap-1.5">
            {r.kind === "ocr" && r.evidence_id && (
              <button className="btn btn-sm" onClick={open}>
                <Maximize2 className="h-3.5 w-3.5" /> Open in viewer
              </button>
            )}
            {r.evidence_id && (
              <button className="btn btn-sm btn-ghost" onClick={() => openEvidence(r.evidence_id!)}>
                Details
              </button>
            )}
            {r.post_id && (
              <button className="btn btn-sm btn-ghost" onClick={() => openPost(r.post_id!)}>
                Open post
              </button>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

function EntitiesPanel({ onPick }: { onPick: (v: string) => void }) {
  const q = useQuery({ queryKey: ["text-entities"], queryFn: () => get<EntitiesResponse>("/api/texts/entities") });
  const [tab, setTab] = useState("url");
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const ents = q.data.entities;
  const cur = ents[tab];
  return (
    <section className="panel" data-testid="entities">
      <div className="border-b border-line px-3 py-2.5">
        <h2 className="text-[13px] font-semibold">Entities</h2>
        <p className="mt-0.5 text-[11px] text-faint">Found by pattern in {plural(q.data.documents, "document")}. Click one to search for it.</p>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line p-2">
        {Object.entries(ents).map(([k, v]) => {
          const I = ENTITY_ICON[k] ?? Hash;
          return (
            <button key={k} className={`btn btn-sm h-6 px-2 text-[11px] ${tab === k ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setTab(k)} title={v.label}>
              <I className="h-3 w-3" /> {v.items.length}
            </button>
          );
        })}
      </div>
      <div className="p-2">
        <div className="mb-1 px-1 text-[11px] font-medium text-muted">{cur.label}</div>
        {cur.note && <div className="mb-2 rounded border border-warn/30 bg-warn/5 px-2 py-1.5 text-[11px] text-warn">{cur.note}</div>}
        {cur.items.length === 0 ? (
          <div className="px-1 py-2 text-[11px] text-faint">None found.</div>
        ) : (
          <ul className="max-h-64 overflow-y-auto">
            {cur.items.map((e) => (
              <li key={e.value}>
                <button className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-raised" onClick={() => onPick(e.value)} data-testid="entity-item">
                  <span className="mono min-w-0 flex-1 truncate" dir="auto">
                    {e.value}
                  </span>
                  <span className="tabular-nums text-faint">{e.count}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function TagCloud({ onPick }: { onPick: (v: string) => void }) {
  const q = useQuery({ queryKey: ["text-tags"], queryFn: () => get<TagsResponse>("/api/texts/tags") });
  if (!q.data) return null;
  const groups = [
    { name: "Hashtags", prefix: "#", items: q.data.hashtags },
    { name: "Mentions", prefix: "@", items: q.data.mentions },
  ];
  return (
    <section className="panel" data-testid="tag-cloud">
      <div className="border-b border-line px-3 py-2.5">
        <h2 className="text-[13px] font-semibold">Hashtags and mentions in posts</h2>
        <p className="mt-0.5 text-[11px] text-faint">Counted once per post, from {plural(q.data.posts, "post")}.</p>
      </div>
      <div className="flex flex-col gap-3 p-3">
        {groups.map((g) => {
          const max = Math.max(1, ...g.items.map((i) => i.count));
          return (
            <div key={g.name}>
              <div className="mb-1 text-[11px] font-medium text-muted">{g.name}</div>
              {g.items.length === 0 ? (
                <div className="text-[11px] text-faint">None.</div>
              ) : (
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {g.items.map((t) => (
                    <button
                      key={t.value}
                      className="text-accent/90 hover:text-accent hover:underline"
                      style={{ fontSize: `${11 + Math.round((t.count / max) * 7)}px` }}
                      onClick={() => onPick(`${g.prefix}${t.value}`.replace(/^[#@]/, ""))}
                      title={`${plural(t.count, "post")}`}
                      dir="auto"
                    >
                      {g.prefix}
                      {t.value}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
