import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Camera, FileText, Globe, Hash, Mail, Maximize2, MessageSquare, Phone, Search, StickyNote, Car, Copy, Earth, X } from "lucide-react";
import { get, project, put } from "@/lib/api";
import { toast, useUi } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { formatDuration } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { Thumb } from "@/components/evidence";
import { SendToBoard } from "@/features/board/send";
import { PinButton } from "@/features/pinned/PinButton";
import { ClueButton } from "@/features/practice/ClueButton";
import { endingCounts, webEnding } from "@/features/where/clues";
import { addClue } from "@/features/where/store";
import { copyText } from "@/lib/copy";
import { ScanBar, type ScanStatusBase } from "./ScanBar";
import { BoxedThumb } from "./BoxedThumb";
import type { OcrWord } from "@/features/viewer/types";
import { tr, tx } from "@/lib/i18n";
import { serverText } from "@/lib/serverText";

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
  { id: "ocr", label: tr("Text in pictures") },
  { id: "post", label: tr("Posts") },
  { id: "note", label: tr("Notes") },
  { id: "capture", label: tr("Saved pages") },
];

const KIND_META: Record<SearchResult["kind"], { label: string; icon: typeof FileText }> = {
  ocr: { label: tr("Picture"), icon: FileText },
  post: { label: tr("Post"), icon: MessageSquare },
  note: { label: tr("Note"), icon: StickyNote },
  capture: { label: tr("Saved page"), icon: Camera },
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
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  // the search box at the top can ask for other words while this page is open
  const given = params.get("q");
  useEffect(() => {
    if (given === null) return;
    setQ(given);
    setParams({}, { replace: true });
  }, [given, setParams]);
  const [kinds, setKinds] = useState<string[]>([]);
  const query = useDebounced(q.trim(), 250);
  const status = useQuery({ queryKey: ["texts-status"], queryFn: () => get<TextsStatus>("/api/texts/status") });
  const results = useQuery({
    queryKey: ["text-search", query, kinds],
    queryFn: () => get<SearchResponse>(`/api/texts/search?${new URLSearchParams({ q: query, kinds: kinds.join(), limit: "100" })}`),
    enabled: query.length > 0,
    placeholderData: (prev) => prev,
  });
  const searchFor = (value: string) => setQ(/\s/.test(value) ? `"${value}"` : value);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={tr("Text search")} subtitle={tr("Search the text in your pictures, videos, posts, notes and saved pages")} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
        {status.data ? (
          <ScanBar
            kind="ocr"
            status={status.data}
            detail={
              <span className="flex items-center gap-2">
                {tr("Tesseract {0} · videos sampled every {1} s (up to {2} frames) ·", status.data.tesseract || "?", status.data.sample.every_s, status.data.sample.max_frames)}
                <Languages status={status.data} />
              </span>
            }
          />
        ) : status.isError ? (
          <ErrorState error={status.error} onRetry={() => status.refetch()} />
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[18rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 start-3 h-4 w-4 -translate-y-1/2 text-faint" />
            <input
              className="input h-10 w-full pe-9 ps-9 text-sm"
              placeholder={tr("Search. Use \"quotes\" for an exact phrase")}
              value={q}
              dir="auto"
              autoFocus
              onChange={(e) => setQ(e.target.value)}
              data-testid="text-search"
            />
            {q && (
              <button className="absolute top-1/2 end-2 -translate-y-1/2 p-1 text-faint hover:text-fg" onClick={() => setQ("")} aria-label={tr("Clear search")}>
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex gap-1" role="group" aria-label={tr("What to search")}>
            <button className={`btn btn-sm ${kinds.length ? "btn-ghost" : "border-accent/50 text-accent"}`} onClick={() => setKinds([])} aria-pressed={!kinds.length}>{tr("Everything")}</button>
            {KIND_FILTERS.map((k) => (
              <button key={k.id} className={`btn btn-sm ${kinds.includes(k.id) ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setKinds((o) => (o.includes(k.id) ? o.filter((x) => x !== k.id) : KIND_FILTERS.map((x) => x.id).filter((x) => x === k.id || o.includes(x))))} aria-pressed={kinds.includes(k.id)}>
                {k.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 gap-4">
          <div className="min-w-0 flex-1 overflow-y-auto pe-1" data-testid="search-results">
            {!query ? (
              <EmptyState
                icon={<Search className="h-6 w-6" />}
                title={tr("Type to search")}
                body={
                  <>
                    {tr("Searches text in pictures and videos, posts, notes and saved pages. Arabic is found with or without short vowels, and ")}<bdi dir="rtl">أ إ آ</bdi>, <bdi dir="rtl">ى ي</bdi>{tr(" and ")}
                    <bdi dir="rtl">ة ه</bdi>{tr(" count as the same letter.")}
                  </>
                }
              />
            ) : results.isError ? (
              <ErrorState error={results.error} onRetry={() => results.refetch()} />
            ) : !results.data ? (
              <Loading label={tr("Searching…")} />
            ) : results.data.error ? (
              <ErrorState error={tr("This search did not work: {0}", results.data.error)} />
            ) : results.data.results.length === 0 ? (
              <EmptyState icon={<Search className="h-6 w-6" />} title={tr("Nothing found for “{0}”", results.data.query)} body={tr("{0} searched.", plural(results.data.index.docs, "document"))} />
            ) : (
              <>
                <div className="mb-2 text-xs text-muted" data-testid="result-count">
                  {tx("{0} · {1} searched", results.data.total > results.data.results.length ? tr("Showing the best {0} of {1}", results.data.results.length, results.data.total) : plural(results.data.total, "result"), plural(results.data.index.docs, "document"))}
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
      toast.success(tr("Languages saved"), tr("Run “Read text” again to use them on files that were read before."));
    },
    onError: (e) => toast.error(tr("Could not save languages"), errorMessage(e)),
  });
  return (
    <span className="relative">
      <button className="text-accent hover:underline" onClick={() => (setSel(status.languages), setOpen((o) => !o))} data-testid="ocr-languages">
        {tx("languages {0}", status.languages.join(" + "))}
      </button>
      {open && (
        <div className="absolute top-6 start-0 z-20 w-56 rounded-md border border-line bg-panel-2 p-3 text-xs text-fg shadow-xl">
          <div className="mb-2 font-medium">{tr("Languages")}</div>
          {status.available_languages.map((l) => (
            <label key={l} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" className="accent-[var(--color-accent)]" checked={sel.includes(l)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, l] : s.filter((x) => x !== l)))} />
              <span className="mono">{l}</span>
              <span className="text-faint">{LANG_NAMES[l] ?? ""}</span>
            </label>
          ))}
          <div className="mt-2 text-faint">{tr("More languages: put their .traineddata in tools\\tessdata.")}</div>
          <div className="mt-2 flex justify-end gap-2">
            <button className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>
              {tr("Cancel")}
            </button>
            <button className="btn btn-sm btn-primary" disabled={!sel.length || save.isPending} onClick={() => save.mutate()}>
              {tr("Save")}
            </button>
          </div>
        </div>
      )}
    </span>
  );
}

const LANG_NAMES: Record<string, string> = { eng: tr("English"), ara: tr("Arabic"), fas: tr("Persian"), urd: tr("Urdu"), fra: tr("French"), deu: tr("German"), spa: tr("Spanish"), tur: tr("Turkish"), rus: tr("Russian") };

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
  const text = r.snippet.map((s) => s.text).join("").trim();
  const frame = r.kind === "ocr" && ev.data?.kind === "video" ? (r.frame_index ?? null) : null;

  const open = () => {
    if (r.kind === "ocr" && r.evidence_id) openViewer({ id: r.evidence_id, frame: r.frame_index ?? null, overlay: "ocr" });
    else if (r.post_id) openPost(r.post_id);
    else if (r.evidence_id) openEvidence(r.evidence_id);
    else if (r.account_id) navigate("/session");
    else if (r.timeline_event_id) navigate("/timeline");
  };

  return (
    <div className="panel flex gap-3 p-3 hover:border-line-strong" data-testid="search-result" data-kind={r.kind}>
      <button className="w-44 shrink-0 self-start overflow-hidden rounded-md border border-line" onClick={open} aria-label={tr("Open {0}", r.title || meta.label)}>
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
            {r.title_snippet.length ? <Snippet segs={r.title_snippet} /> : r.title || tr("Untitled")}
          </span>
          {r.frame_ms !== null && r.frame_ms !== undefined && (
            <span className="mono shrink-0 text-faint">
              {tx("frame {0} · {1}", (r.frame_index ?? 0) + 1, formatDuration(r.frame_ms / 1000, true))}
            </span>
          )}
        </div>
        <p className="mt-1.5 line-clamp-3 text-[13px] leading-relaxed text-muted">
          <Snippet segs={r.snippet} />
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-faint">
          {r.kind === "ocr" && (
            <span className="chip border border-warn/30 bg-warn/5 text-warn" title={r.method}>
              {tx("Indicator · OCR {0} · confidence {1}%{2}", r.lang, r.confidence, hits ? ` · ${plural(hits, "matching word")}` : "")}
            </span>
          )}
          {r.url && <span className="mono truncate">{r.url}</span>}
          <span className="ms-auto flex flex-wrap justify-end gap-1.5">
            {text && (
              <button className="btn btn-sm btn-ghost" onClick={() => void copyText(text)} aria-label={tr("Copy this text")} title={tr("Copy this text")}>
                <Copy className="h-3.5 w-3.5" />
              </button>
            )}
            {(ev.data || r.post_id) && (
              <>
                <PinButton small kind={r.post_id ? "post" : "evidence"} id={r.post_id ?? r.evidence_id!} frame={r.post_id ? null : frame} />
                <SendToBoard type={r.post_id ? "post" : "media"} refId={r.post_id ?? r.evidence_id!} className="btn btn-sm btn-ghost" data={frame === null ? {} : { frame, frame_ms: r.frame_ms ?? 0 }} />
              </>
            )}
            {text && <ClueButton small start={{ saw: text.slice(0, 1000), source: r.url ?? "", evidence_id: r.evidence_id ?? null, frame }} />}
            {r.kind === "ocr" && r.evidence_id && (
              <button className="btn btn-sm" onClick={open}>
                <Maximize2 className="h-3.5 w-3.5" />{tr(" Open in viewer")}
              </button>
            )}
            {r.evidence_id && (
              <button className="btn btn-sm btn-ghost" onClick={() => openEvidence(r.evidence_id!)}>
                {tr("Details")}
              </button>
            )}
            {r.post_id && (
              <button className="btn btn-sm btn-ghost" onClick={() => openPost(r.post_id!)}>
                {tr("Open post")}
              </button>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The country a phone number or a web address points to, as a clue in the country finder. */
async function countryClue(tab: string, value: string): Promise<boolean> {
  const from = project.tag;
  if (tab === "phone") {
    try {
      const r = await get<{ label: string; codes: string[] }>(`/api/where/phone?text=${encodeURIComponent(value)}`);
      if (from !== project.tag) return false; // another project was opened meanwhile
      addClue({ kind: "phone", value: r.label, label: r.label, fits: r.codes });
      return true;
    } catch (e) {
      toast.error(tr("This number does not say which country"), errorMessage(e));
      return false;
    }
  }
  const end = webEnding(value);
  if (!end || !endingCounts(value)) {
    toast.info(tr("This address does not say which country"), tr("Endings such as .com or .io are used everywhere."));
    return false;
  }
  addClue({ kind: "web", value: end, label: `.${end}` });
  return true;
}

function EntitiesPanel({ onPick }: { onPick: (v: string) => void }) {
  const q = useQuery({ queryKey: ["text-entities"], queryFn: () => get<EntitiesResponse>("/api/texts/entities") });
  const [tab, setTab] = useState("url");
  const navigate = useNavigate();
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const ents = q.data.entities;
  const cur = ents[tab];
  return (
    <section className="panel" data-testid="entities">
      <div className="border-b border-line px-3 py-2.5">
        <h2 className="text-[13px] font-semibold">{tr("Names and numbers")}</h2>
        <p className="mt-0.5 text-xs text-faint">{tx("Links, phone numbers and more, found in {0}. Click one to search for it.", plural(q.data.documents, "document"))}</p>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-line p-2">
        {Object.entries(ents).map(([k, v]) => {
          const I = ENTITY_ICON[k] ?? Hash;
          return (
            <button key={k} className={`btn btn-sm h-6 px-2 text-xs ${tab === k ? "border-accent/50 text-accent" : "btn-ghost"}`} onClick={() => setTab(k)} title={serverText(v.label)}>
              <I className="h-3 w-3" /> {v.items.length}
            </button>
          );
        })}
      </div>
      <div className="p-2">
        <div className="mb-1 px-1 text-xs font-medium text-muted">{serverText(cur.label)}</div>
        {cur.note && <div className="mb-2 rounded border border-warn/30 bg-warn/5 px-2 py-1.5 text-xs text-warn">{serverText(cur.note)}</div>}
        {cur.items.length === 0 ? (
          <div className="px-1 py-2 text-xs text-faint">{tr("None found.")}</div>
        ) : (
          <ul className="max-h-64 overflow-y-auto">
            {cur.items.map((e) => (
              <li key={e.value} className="group flex items-center">
                <button className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-start text-xs hover:bg-raised" onClick={() => onPick(e.value)} data-testid="entity-item">
                  <span className="mono min-w-0 flex-1 truncate" dir="auto">
                    {e.value}
                  </span>
                  <span className="tabular-nums text-faint">{e.count}</span>
                </button>
                {["phone", "url", "email"].includes(tab) && (
                  <button className="btn btn-ghost btn-sm h-6 px-1" aria-label={tr("Which country? {0}", e.value)} title={tr("Add to the country finder")} data-testid="entity-country" onClick={() => void countryClue(tab, e.value).then((ok) => ok && navigate("/where?q=country"))}>
                    <Earth className="h-3.5 w-3.5" />
                  </button>
                )}
                <button className="btn btn-ghost btn-sm h-6 px-1" aria-label={tr("Copy {0}", e.value)} title={tr("Copy")} onClick={() => void copyText(e.value)}>
                  <Copy className="h-3.5 w-3.5" />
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
    { name: tr("Hashtags"), prefix: "#", items: q.data.hashtags },
    { name: tr("Mentions"), prefix: "@", items: q.data.mentions },
  ];
  return (
    <section className="panel" data-testid="tag-cloud">
      <div className="border-b border-line px-3 py-2.5">
        <h2 className="text-[13px] font-semibold">{tr("Hashtags and mentions in posts")}</h2>
        <p className="mt-0.5 text-xs text-faint">{tx("Counted once per post, from {0}.", plural(q.data.posts, "post"))}</p>
      </div>
      <div className="flex flex-col gap-3 p-3">
        {groups.map((g) => {
          const max = Math.max(1, ...g.items.map((i) => i.count));
          return (
            <div key={g.name}>
              <div className="mb-1 text-xs font-medium text-muted">{g.name}</div>
              {g.items.length === 0 ? (
                <div className="text-xs text-faint">{tr("None.")}</div>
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
