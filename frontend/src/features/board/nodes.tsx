import { createContext, lazy, memo, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BaseEdge, EdgeLabelRenderer, Handle, NodeResizer, Position, useInternalNode, useStore, type Edge, type EdgeProps, type InternalNode, type Node, type NodeProps } from "@xyflow/react";
import { useNavigate } from "react-router-dom";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Bold, Box, ExternalLink, Heading2, Italic, Link2, List, MapPin, Play } from "lucide-react";
import { platformLabel } from "@/lib/accounts";
import { post } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { KindIcon } from "@/components/evidence";
import type { ModelView } from "@/features/model/scene";
import { cardTitle, GRID, num, sourceBadge, str, threadPath, type Card, type CardInfo, type Group, type Rect, type Thread } from "./model";
import { safeUrl } from "@/lib/safeUrl";
import { patchCard, useBoard } from "./store";
import { caseUrl } from "@/lib/caseSwitch";
import { tr } from "@/lib/i18n";

const ModelViewer = lazy(() => import("./ModelViewer"));

/** What the page tells its cards: the current tool, search hits, and which note / model is open. */
const MAX_SIDE = 4000; // the server refuses larger cards

export interface BoardUi {
  mode: "pan" | "select" | "thread";
  snap: boolean;
  from: string | null; // first card of a thread being drawn
  hits: Set<string> | null;
  active: string | null; // note / text being edited, or 3D model being viewed
  setActive: (id: string | null) => void;
}
export const BoardUiContext = createContext<BoardUi>({ mode: "pan", snap: true, from: null, hits: null, active: null, setActive: () => undefined });

export type CardNodeT = Node<{ card: Card }, "card">;
export type GroupNodeT = Node<{ group: Group }, "group-frame">;
export type BoardNode = CardNodeT | GroupNodeT;
export type ThreadEdgeT = Edge<{ thread: Thread }, "thread">;

export const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

export const CardNode = memo(function CardNode({ id, data, selected }: NodeProps<CardNodeT>) {
  const { card } = data;
  const info = useBoard((s) => s.info[id]);
  const ui = useContext(BoardUiContext);
  const dim = ui.hits && !ui.hits.has(id);
  const ring = ui.from === id ? "ring-2 ring-warn" : ui.hits?.has(id) ? "ring-2 ring-accent" : selected ? "ring-2 ring-accent/80" : "";
  const look = card.type === "note" ? "border border-[#fcd34d] bg-[#fde68a] text-[#292524]" : card.type === "text" ? "" : "border border-line-strong bg-panel text-fg shadow-lg shadow-black/30";
  return (
    <div className={`group/card h-full w-full rounded-lg transition-opacity ${look} ${ring} ${dim ? "opacity-25" : ""}`} data-testid="board-card" data-type={card.type} data-id={id}>
      <NodeResizer
        isVisible={!!selected && ui.mode !== "thread"}
        minWidth={card.type === "text" ? 60 : 120}
        minHeight={card.type === "text" ? 32 : 80}
        maxWidth={MAX_SIDE}
        maxHeight={MAX_SIDE}
        lineClassName="!border-accent/50"
        handleClassName="!h-2 !w-2 !rounded-sm !border-accent !bg-bg"
        onResizeEnd={(_, p) => {
          const r = (n: number) => (ui.snap ? Math.round(n / GRID) * GRID : Math.round(n));
          useBoard.getState().commit((s) => (s.cards[id] ? { ...s, cards: { ...s.cards, [id]: { ...s.cards[id], x: p.x, y: p.y, w: Math.min(MAX_SIDE, Math.max(60, r(p.width))), h: Math.min(MAX_SIDE, Math.max(32, r(p.height))) } } } : s));
        }}
      />
      {SIDES.map((p) => (
        <Handle key={p} id={p} type="source" position={p} className="!h-2.5 !w-2.5 !border-bg !bg-accent opacity-0 transition-opacity group-hover/card:opacity-100" title={tr("Drag to another card to connect them")} />
      ))}
      <div className="h-full w-full overflow-hidden rounded-[7px]">
        <Body card={card} info={info} />
      </div>
    </div>
  );
});

function Body({ card, info }: { card: Card; info?: CardInfo }) {
  switch (card.type) {
    case "media": return <MediaCard card={card} info={info} />;
    case "person": return <PersonCard card={card} info={info} />;
    case "post": return <PostCard card={card} info={info} />;
    case "link": return <LinkCard card={card} info={info} />;
    case "note": return <NoteCard card={card} />;
    case "text": return <TextCard card={card} />;
    case "map": return <MapCard card={card} />;
    case "model": return <ModelCard card={card} info={info} />;
  }
}

/** A plain click opens the item; with Ctrl / Shift, or while drawing threads, the click only selects. */
function useOpen(fn: () => void) {
  const { mode } = useContext(BoardUiContext);
  return (e: React.MouseEvent) => {
    if (mode === "thread" || e.ctrlKey || e.shiftKey || e.metaKey) return;
    fn();
  };
}

function Picture({ src, alt, fit, fallback }: { src?: string | null; alt: string; fit: "contain" | "cover"; fallback: ReactNode }) {
  const [bad, setBad] = useState<string | null>(null);
  if (!src || bad === src) return <div className="flex h-full w-full items-center justify-center bg-bg text-faint">{fallback}</div>;
  return <img src={caseUrl(src)} alt={alt} draggable={false} loading="lazy" onError={() => setBad(src)} className={`h-full w-full bg-bg ${fit === "cover" ? "object-cover" : "object-contain"}`} />;
}

function Foot({ title, sub, icon }: { title: string; sub: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 px-2.5">
      {icon}
      <div className="min-w-0">
        <div className="truncate text-xs font-semibold" title={title}>{title}</div>
        <div className="truncate text-[11px] text-muted">{sub}</div>
      </div>
    </div>
  );
}

function MediaCard({ card, info }: { card: Card; info?: CardInfo }) {
  const visual = info?.kind === "image" || info?.kind === "video";
  const open = useOpen(() => {
    const ui = useUi.getState();
    if (!card.ref_id) return;
    if (visual) ui.openViewer({ id: card.ref_id, frame: num(card.data.frame), recipe: Array.isArray(card.data.recipe) ? (card.data.recipe as ({ op: string } & Record<string, unknown>)[]) : undefined });
    else ui.setOpenEvidence(card.ref_id);
  });
  return (
    <div className="flex h-full flex-col">
      <button className="relative min-h-0 flex-1" onClick={open} title={visual ? tr("Open in the viewer") : tr("Open file details")} data-testid="card-open">
        <Picture src={info?.image} alt={cardTitle(card, info)} fit="contain" fallback={<KindIcon kind={info?.kind ?? "other"} className="h-8 w-8" />} />
        {info?.kind === "video" && num(card.data.frame) === null && <span className="absolute inset-0 m-auto flex h-9 w-9 items-center justify-center rounded-full bg-bg/75"><Play className="h-4 w-4 text-fg" /></span>}
      </button>
      <Foot title={cardTitle(card, info)} sub={sourceBadge(card, info)} />
    </div>
  );
}

function PersonCard({ card, info }: { card: Card; info?: CardInfo }) {
  const name = cardTitle(card, info);
  const handle = str(card.data.handle) || info?.handle;
  return (
    <div className="flex h-full items-center gap-3 px-3.5">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-raised text-[15px] font-semibold text-accent">{[...name][0]?.toUpperCase()}</div>
      <div className="min-w-0">
        <div className="truncate text-[13px] font-semibold" title={name}>{name}</div>
        {handle && <div className="truncate text-xs text-muted">@{handle.replace(/^@/, "")}{info?.platform && ` · ${platformLabel(info.platform)}`}</div>}
        {str(card.data.role) && <div className="truncate text-xs text-accent">{str(card.data.role)}</div>}
      </div>
    </div>
  );
}

function PostCard({ card, info }: { card: Card; info?: CardInfo }) {
  const zone = useDisplayZone();
  const open = useOpen(() => card.ref_id && useUi.getState().setOpenPost(card.ref_id));
  return (
    <button className="flex h-full w-full flex-col text-start" onClick={open} title={tr("Open the post")} data-testid="card-open">
      <div className="px-2.5 pt-2 pb-1.5">
        <div className="truncate text-xs font-semibold">{info?.author || tr("Unknown author")}</div>
        <div className="truncate text-[11px] text-muted">{platformLabel(info?.platform ?? "")} · {info?.posted_at_utc ? formatTime(info.posted_at_utc, zone) : tr("no date")}</div>
      </div>
      {info?.image && <div className="min-h-0 w-full flex-1"><Picture src={info.image} alt="" fit="cover" fallback={null} /></div>}
      <div dir="auto" className={`px-2.5 py-1.5 text-xs leading-snug whitespace-pre-wrap ${info?.image ? "line-clamp-3 shrink-0" : "min-h-0 flex-1 overflow-hidden"}`}>{info?.text || <span className="text-faint">{tr("No text")}</span>}</div>
    </button>
  );
}

function LinkCard({ card, info }: { card: Card; info?: CardInfo }) {
  const url = safeUrl(str(card.data.url) || info?.url || "");
  const open = useOpen(() => info?.screenshot_id && useUi.getState().openViewer({ id: info.screenshot_id }));
  return (
    <div className="flex h-full flex-col">
      <button className="min-h-0 flex-1" onClick={open} disabled={!info?.screenshot_id} title={info?.screenshot_id ? tr("Open the screenshot") : undefined}>
        <Picture src={info?.image} alt="" fit="cover" fallback={<div className="flex flex-col items-center gap-1 text-[11px]"><Link2 className="h-6 w-6" />{card.ref_id ? "" : tr("Not captured")}</div>} />
      </button>
      <div className="flex items-center">
        <div className="min-w-0 flex-1">
          <Foot title={cardTitle(card, info)} sub={url ?? tr("no address")} icon={info?.favicon ? <img src={info.favicon} alt="" className="h-4 w-4 shrink-0" draggable={false} /> : <Link2 className="h-4 w-4 shrink-0 text-faint" />} />
        </div>
        {url && <a className="nodrag px-2 text-faint hover:text-fg" href={url} target="_blank" rel="noreferrer noopener" title={tr("Open the live page in a new tab (uses the internet)")} aria-label={tr("Open the live page")}><ExternalLink className="h-3.5 w-3.5" /></a>}
      </div>
    </div>
  );
}

function MapCard({ card }: { card: Card }) {
  const lat = Number(card.data.lat);
  const lon = Number(card.data.lon);
  const snap = str(card.data.snapshot);
  const navigate = useNavigate();
  const open = useOpen(() => {
    const [map, pin] = [num(card.data.map_id), num(card.data.pin_id)];
    const q = new URLSearchParams({ lat: String(lat), lon: String(lon), label: cardTitle(card), how: "From a map card on the board" });
    if (map !== null) q.set("map", String(map));
    if (pin !== null) q.set("pin", String(pin));
    navigate(`/landmark?${q}`);
  });
  return (
    <div className="flex h-full flex-col">
      <button className="min-h-0 flex-1" onClick={open} title={tr("Open on the map")} data-testid="map-open"><Picture src={snap ? `/api/board/assets/${snap}` : null} alt={tr("Map")} fit="cover" fallback={<MapPin className="h-7 w-7" />} /></button>
      <Foot title={cardTitle(card)} sub={<>{lat.toFixed(6)}, {lon.toFixed(6)}{card.data.tiles === false && tr(" · no map tiles (offline)")}</>} icon={<MapPin className="h-4 w-4 shrink-0 text-danger" />} />
    </div>
  );
}

function ModelCard({ card, info }: { card: Card; info?: CardInfo }) {
  const { active, setActive, mode } = useContext(BoardUiContext);
  const snap = str(card.data.snapshot);
  const live = active === card.id;
  const keep = async (view: ModelView, png: string) => {
    try {
      const { name } = await post<{ name: string }>("/api/board/assets", { png_base64: png });
      patchCard(card.id, { view, snapshot: name });
      setActive(null);
    } catch (e) {
      toast.error(tr("The view could not be saved"), errorMessage(e));
    }
  };
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        {live && card.ref_id ? (
          <Suspense fallback={<div className="p-3 text-xs text-muted">{tr("Loading 3D viewer…")}</div>}>
            <ModelViewer url={caseUrl(`/api/evidence/${card.ref_id}/file`)} name={info?.name ?? tr("The file")} initial={(card.data.view as ModelView) ?? {}} onDone={(v, p) => void keep(v, p)} />
          </Suspense>
        ) : (
          <button className="relative h-full w-full" onClick={() => mode !== "thread" && setActive(card.id)} title={tr("Turn, zoom, wireframe, opacity")} data-testid="card-open">
            <Picture src={snap ? `/api/board/assets/${snap}` : null} alt={tr("3D model")} fit="contain" fallback={<div className="flex flex-col items-center gap-1.5 text-xs"><Box className="h-8 w-8" />{tr("Click to view in 3D")}</div>} />
          </button>
        )}
      </div>
      <Foot title={cardTitle(card, info)} sub={info?.source === "made_3d" ? tr("3D model, unseen sides guessed") : tr("3D model")} icon={<Box className="h-4 w-4 shrink-0 text-accent" />} />
    </div>
  );
}

function NoteCard({ card }: { card: Card }) {
  const { active, setActive } = useContext(BoardUiContext);
  const ref = useRef<HTMLTextAreaElement>(null);
  const editing = active === card.id;
  const text = str(card.data.text);
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  const put = (v: string) => patchCard(card.id, { text: v.slice(0, 20000) }, `note:${card.id}`);
  const around = (mark: string) => {
    const t = ref.current;
    if (!t) return;
    const [a, b] = [t.selectionStart, t.selectionEnd];
    put(text.slice(0, a) + mark + text.slice(a, b) + mark + text.slice(b));
    requestAnimationFrame(() => { t.focus(); t.setSelectionRange(a + mark.length, b + mark.length); });
  };
  const lines = (prefix: string) => {
    const t = ref.current;
    if (!t) return;
    const a = text.lastIndexOf("\n", t.selectionStart - 1) + 1;
    const b = t.selectionEnd;
    put(text.slice(0, a) + text.slice(a, b).split("\n").map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : prefix + l)).join("\n") + text.slice(b));
    requestAnimationFrame(() => t.focus());
  };
  if (editing)
    return (
      <div className="nodrag nopan nowheel flex h-full flex-col">
        <div className="flex gap-0.5 border-b border-black/10 px-1.5 py-1" onMouseDown={(e) => e.preventDefault()}>
          {([[tr("Bold"), Bold, () => around("**")], [tr("Italic"), Italic, () => around("*")], [tr("Heading"), Heading2, () => lines("## ")], [tr("List"), List, () => lines("- ")]] as const).map(([label, Icon, fn]) => (
            <button key={label} className="rounded p-1 hover:bg-black/10" title={label} aria-label={label} onClick={fn}><Icon className="h-3.5 w-3.5" /></button>
          ))}
        </div>
        <textarea ref={ref} dir="auto" className="min-h-0 w-full flex-1 resize-none bg-transparent p-2.5 text-[13px] leading-snug outline-none" value={text} onChange={(e) => put(e.target.value)} onBlur={() => setActive(null)} onKeyDown={(e) => e.key === "Escape" && setActive(null)} aria-label={tr("Note text")} placeholder={tr("Write a note…")} />
      </div>
    );
  return (
    <div dir="auto" className="board-note h-full overflow-hidden p-3 text-[13px] leading-snug" onDoubleClick={() => setActive(card.id)} title={tr("Double-click to edit")}>
      {text ? (
        <Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]} components={{ a: ({ href, children }) => <a className="nodrag underline" href={safeUrl(href ?? "") ?? undefined} target="_blank" rel="noreferrer noopener">{children}</a> }}>{text}</Markdown>
      ) : (
        <span className="opacity-50">{tr("Double-click to write")}</span>
      )}
    </div>
  );
}

function TextCard({ card }: { card: Card }) {
  const { active, setActive } = useContext(BoardUiContext);
  const size = num(card.data.size) ?? 22;
  const style = { fontSize: size, color: str(card.data.color) || "#e6e9ee", lineHeight: 1.25 };
  const ref = useRef<HTMLTextAreaElement>(null);
  const editing = active === card.id;
  useEffect(() => {
    if (editing) ref.current?.select();
  }, [editing]);
  if (editing)
    return <textarea ref={ref} dir="auto" className="nodrag nopan nowheel h-full w-full resize-none bg-transparent px-1 py-0.5 font-semibold outline-none" style={style} value={str(card.data.text)} onChange={(e) => patchCard(card.id, { text: e.target.value.slice(0, 2000) }, `text:${card.id}`)} onBlur={() => setActive(null)} onKeyDown={(e) => e.key === "Escape" && setActive(null)} aria-label={tr("Heading text")} />;
  return <div dir="auto" className="h-full overflow-hidden px-1 py-0.5 font-semibold break-words whitespace-pre-wrap" style={style} onDoubleClick={() => setActive(card.id)} title={tr("Double-click to edit")}>{str(card.data.text) || <span className="opacity-40">{tr("Heading")}</span>}</div>;
}

// ---------------------------------------------------------------- group frame and thread

export const GroupNode = memo(function GroupNode({ data, selected }: NodeProps<GroupNodeT>) {
  const { group: g } = data;
  return (
    <div className="h-full w-full rounded-xl border-[1.5px] border-dashed" style={{ borderColor: g.color, background: `${g.color}0d`, boxShadow: selected ? `0 0 0 2px ${g.color}66` : undefined }} data-testid="board-group" data-id={g.id}>
      <div className="truncate px-3 pt-2 text-xs font-semibold" style={{ color: g.color }}>{g.name || tr("Group")} – {plural(g.card_ids.length, "card")}</div>
    </div>
  );
});

const rect = (n: InternalNode | undefined): Rect | null =>
  n ? { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? n.width ?? 0, h: n.measured.height ?? n.height ?? 0 } : null;

export const ThreadEdge = memo(function ThreadEdge({ id, source, target, data, selected }: EdgeProps<ThreadEdgeT>) {
  const a = rect(useInternalNode(source));
  const b = rect(useInternalNode(target));
  const select = useStore((s) => s.addSelectedEdges);
  if (!a || !b || !data) return null;
  const t = data.thread;
  const p = threadPath(a, b);
  return (
    <>
      <BaseEdge id={id} path={p.d} interactionWidth={18} style={{ stroke: t.color, strokeWidth: selected ? 3.5 : 2, strokeDasharray: t.style === "dashed" ? "7 5" : undefined }} />
      <EdgeLabelRenderer>
        {(t.label || selected) && (
          <button
            className="nodrag nopan pointer-events-auto absolute max-w-[180px] truncate rounded-full border bg-panel px-2.5 py-0.5 text-xs font-semibold"
            style={{ transform: `translate(-50%,-50%) translate(${p.mid.x}px,${p.mid.y}px)`, borderColor: t.color, color: t.color, zIndex: 5 }}
            onClick={() => select([id])}
            title={tr("Edit this thread")}
            data-testid="thread-label"
          >
            {t.label || tr("Add label")}
          </button>
        )}
      </EdgeLabelRenderer>
    </>
  );
});
