import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Background, BackgroundVariant, ConnectionMode, Controls, MiniMap, ReactFlow, ReactFlowProvider, applyEdgeChanges, applyNodeChanges, useReactFlow, type Connection, type EdgeChange, type NodeChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertTriangle, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, Box, Check, Copy, Download, Group as GroupIcon, Hand, HardDriveUpload, Images, Link2, Loader2, Magnet, MapPin, Maximize, MessageSquare, MousePointer2, Pin, Redo2, Search, Spline, StickyNote, Trash2, Type, Undo2, User, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { filesFromDrop, filesFromInput, type PickedFile } from "@/features/collect/collectFiles";
import { ask, post, type ImportReport, type Job } from "@/lib/api";
import { errorMessage, plural } from "@/lib/format";
import { moveMs } from "@/lib/motion";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { toast, useUi } from "@/lib/stores";
import { uploadBatch } from "@/lib/upload";
import { waitForJob } from "@/lib/ws";
import { LibraryDialog, LinkDialog, PersonDialog, PostDialog, type NewCard } from "./dialogs";
import { drawBoard } from "./picture";
import { addToGroup, align, cardTitle, COLORS, copyPart, counts, DEFAULT_SIZE, distribute, GRID, groupCards, groupRect, matches, moveCards, newId, num, pastePart, placeBlock, RELATIONS, str, ungroupCards, type Align, type Card, type CardType, type Rect, type Snap, type Thread } from "./model";
import { BoardUiContext, CardNode, GroupNode, SIDES, ThreadEdge, type BoardNode, type BoardUi, type ThreadEdgeT } from "./nodes";
import { boardCase, deleteItems, patchCard, useBoard } from "./store";
import { tr, tx } from "@/lib/i18n";

const MapPicker = lazy(() => import("./MapPicker"));

const nodeTypes = { card: CardNode, "group-frame": GroupNode };
const edgeTypes = { thread: ThreadEdge };
const G = "g:";

type DialogName = "library" | "models" | "post" | "person" | "link" | "map" | null;

let clipboard: { case: string; part: Snap; times: number } | null = null;

function readSnapPref(): boolean {
  try {
    return localStorage.getItem("trace.boardSnap") !== "0";
  } catch {
    return true;
  }
}

const handlesFor = (w: number, h: number) =>
  // given up front so threads to cards outside the visible area can be drawn before those cards ever render
  SIDES.map((position, i) => ({ id: position, type: "source" as const, position, x: [w / 2, w, w / 2, 0][i] - 5, y: [0, h / 2, h, h / 2][i] - 5, width: 10, height: 10 }));

/** Rebuild React Flow's nodes from the saved board, keeping the selection and untouched objects. */
function buildNodes(s: Snap, prev: BoardNode[], select?: Set<string>): BoardNode[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  const cards: BoardNode[] = Object.values(s.cards).map((c) => {
    const o = old.get(c.id);
    const selected = select ? select.has(c.id) : !!o?.selected;
    if (o?.type === "card" && o.data.card === c && !!o.selected === selected && o.position.x === c.x && o.position.y === c.y && o.width === c.w && o.height === c.h) return o;
    return { id: c.id, type: "card", position: { x: c.x, y: c.y }, width: c.w, height: c.h, measured: { width: c.w, height: c.h }, handles: handlesFor(c.w, c.h), data: { card: c }, selected, zIndex: 1 };
  });
  const groups: BoardNode[] = Object.values(s.groups).map((g) => {
    const o = old.get(G + g.id);
    return { id: G + g.id, type: "group-frame", position: { x: 0, y: 0 }, data: { group: g }, selected: select ? select.has(G + g.id) : !!o?.selected, zIndex: -1 };
  });
  return frame([...groups, ...cards]);
}

/** Fit every group frame around where its cards are right now (also in the middle of a drag). */
function frame(nodes: BoardNode[]): BoardNode[] {
  if (!nodes.some((n) => n.type === "group-frame")) return nodes;
  const rects = new Map<string, Rect>();
  for (const n of nodes) if (n.type === "card") rects.set(n.id, { x: n.position.x, y: n.position.y, w: n.width ?? 0, h: n.height ?? 0 });
  return nodes.map((n) => {
    if (n.type !== "group-frame") return n;
    const r = groupRect(n.data.group, (id) => rects.get(id));
    if (!r || (r.x === n.position.x && r.y === n.position.y && r.w === n.width && r.h === n.height)) return n;
    return { ...n, position: { x: r.x, y: r.y }, width: r.w, height: r.h, measured: { width: r.w, height: r.h } };
  });
}

export function BoardPage() {
  const loaded = useBoard((s) => s.loaded);
  const loadError = useBoard((s) => s.loadError);
  useEffect(() => {
    void useBoard.getState().load();
    return () => void useBoard.getState().leave();
  }, []);
  if (loadError) return <ErrorState error={loadError} onRetry={() => void useBoard.getState().load()} />;
  if (!loaded) return <Loading />;
  return (
    <ReactFlowProvider>
      <Board />
    </ReactFlowProvider>
  );
}

function Board() {
  const rf = useReactFlow<BoardNode, ThreadEdgeT>();
  const qc = useQueryClient();
  const zone = useDisplayZone();
  const { data: kase } = useCurrentCase();
  const snap = useBoard((s) => s.snap);
  const info = useBoard((s) => s.info);
  const commit = useBoard((s) => s.commit);
  const canUndo = useBoard((s) => s.past.length > 0);
  const canRedo = useBoard((s) => s.future.length > 0);
  const area = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  const [mode, setModeRaw] = useState<BoardUi["mode"]>("pan");
  const [from, setFrom] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [grid, setGrid] = useState(readSnapPref);
  const [dialog, setDialog] = useState<DialogName>(null);
  const [q, setQ] = useState("");
  const [hit, setHit] = useState(0);
  const [exporting, setExporting] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ text: string; cancel: () => void } | null>(null);
  const [dropping, setDropping] = useState(false);
  const setMode = (m: BoardUi["mode"]) => {
    setModeRaw(m);
    setFrom(null);
  };

  // ---- React Flow's nodes: a live copy of the board that also holds selection and half-finished drags
  const nodesRef = useRef<BoardNode[]>([]);
  const [nodes, setNodesState] = useState<BoardNode[]>(() => (nodesRef.current = buildNodes(snap, [])));
  const [edges, setEdges] = useState<ThreadEdgeT[]>([]);
  const pendingSelect = useRef<Set<string> | undefined>(undefined);
  const setNodes = useCallback((n: BoardNode[]) => {
    nodesRef.current = n;
    setNodesState(n);
  }, []);

  useEffect(() => {
    setNodes(buildNodes(snap, nodesRef.current, pendingSelect.current));
    const fresh = pendingSelect.current;
    pendingSelect.current = undefined;
    setEdges((old) => {
      const was = new Map(old.map((e) => [e.id, e]));
      return Object.values(snap.edges).map((t) => {
        const o = was.get(t.id);
        const selected = fresh ? fresh.has(t.id) : !!o?.selected;
        return o && o.data?.thread === t && !!o.selected === selected ? o : { id: t.id, type: "thread", source: t.source_card, target: t.target_card, data: { thread: t }, selected };
      });
    });
  }, [snap, setNodes]);

  /** Edit the board and select the new things once they are drawn. */
  const commitSelecting = useCallback((fn: (s: Snap) => Snap, ids: string[]) => {
    pendingSelect.current = new Set(ids);
    commit(fn);
  }, [commit]);

  const dragging = useRef(false);
  const onNodesChange = useCallback((changes: NodeChange<BoardNode>[]) => {
    const now = nodesRef.current;
    const moved = new Set(changes.flatMap((c) => (c.type === "position" && c.position ? [c.id] : [])));
    const extra: NodeChange<BoardNode>[] = [];
    const byId = new Map(now.map((n) => [n.id, n]));
    // dragging a frame drags its cards, except those that are being dragged themselves
    for (const c of changes) {
      if (c.type !== "position" || !c.position || !c.id.startsWith(G)) continue;
      const g = byId.get(c.id);
      if (g?.type !== "group-frame") continue;
      const [dx, dy] = [c.position.x - g.position.x, c.position.y - g.position.y];
      if (!dx && !dy) continue;
      for (const id of g.data.group.card_ids) {
        const n = byId.get(id);
        if (n && !moved.has(id)) extra.push({ id, type: "position", position: { x: n.position.x + dx, y: n.position.y + dy } });
      }
    }
    setNodes(frame(applyNodeChanges([...changes.filter((c) => !(c.type === "position" && c.id.startsWith(G)) && c.type !== "remove"), ...extra], now)));
    if (changes.some((c) => c.type === "position" && c.dragging === true)) dragging.current = true;
    if (changes.some((c) => c.type === "position" && c.dragging === false)) {
      // end of a drag, or an arrow key; repeated arrow keys count as one undo step
      const pos = Object.fromEntries(nodesRef.current.flatMap((n) => (n.type === "card" ? [[n.id, { x: Math.round(n.position.x * 100) / 100, y: Math.round(n.position.y * 100) / 100 }]] : [])));
      commit((s) => moveCards(s, pos), dragging.current ? undefined : "nudge");
      dragging.current = false;
    }
  }, [commit, setNodes]);
  const onEdgesChange = useCallback((c: EdgeChange<ThreadEdgeT>[]) => setEdges((e) => applyEdgeChanges(c.filter((x) => x.type !== "remove"), e)), []);

  const selCards = useMemo(() => nodes.filter((n) => n.selected && n.type === "card").map((n) => n.id), [nodes]);
  const selGroups = useMemo(() => nodes.filter((n) => n.selected && n.type === "group-frame").map((n) => n.id.slice(G.length)), [nodes]);
  const selEdges = useMemo(() => edges.filter((e) => e.selected).map((e) => e.id), [edges]);
  const anySelected = selCards.length + selGroups.length + selEdges.length > 0;
  /** selected cards, plus the cards of selected frames */
  const picked = useMemo(() => [...new Set([...selCards, ...selGroups.flatMap((g) => snap.groups[g]?.card_ids ?? [])])], [selCards, selGroups, snap]);

  const selectOnly = useCallback((ids: string[]) => {
    const set = new Set(ids);
    setNodes(nodesRef.current.map((n) => (!!n.selected === set.has(n.id) ? n : { ...n, selected: set.has(n.id) })));
    setEdges((es) => es.map((e) => (!!e.selected === set.has(e.id) ? e : { ...e, selected: set.has(e.id) })));
  }, [setNodes]);

  // ---- adding
  const centre = useCallback(() => {
    const r = area.current!.getBoundingClientRect();
    return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }, [rf]);

  /** Slide the view to a new card when it landed outside the window, at the same zoom. */
  const reveal = useCallback((id: string) => {
    const n = nodesRef.current.find((x) => x.id === id);
    if (!n || n.type !== "card") return;
    const r = area.current?.getBoundingClientRect();
    if (!r) return; // the board was left in the meantime
    const { w, h } = DEFAULT_SIZE[n.data.card.type];
    const a = rf.screenToFlowPosition({ x: r.left, y: r.top });
    const b = rf.screenToFlowPosition({ x: r.right, y: r.bottom });
    const { x, y } = n.position;
    if (x >= a.x && y >= a.y && x + w <= b.x && y + h <= b.y) return;
    void rf.setCenter(x + w / 2, y + h / 2, { zoom: rf.getZoom(), duration: moveMs(300) });
  }, [rf]);

  const addCards = useCallback((list: NewCard[], at?: { x: number; y: number }) => {
    if (!list.length) return;
    const c = at ?? centre();
    const ids = list.map(() => newId());
    commitSelecting((s) => {
      const out: Snap = { ...s, cards: { ...s.cards } };
      const at = placeBlock(s, c.x, c.y, list.map((n) => DEFAULT_SIZE[n.type]));
      list.forEach((n, i) => (out.cards[ids[i]] = { id: ids[i], ...n, ...at[i], ...DEFAULT_SIZE[n.type] }));
      return out;
    }, ids);
    setDialog(null);
    if (list.length === 1 && (list[0].type === "note" || list[0].type === "text")) setActive(ids[0]);
    if (list.length === 1) setTimeout(() => reveal(ids[0]), 60);
    else setTimeout(() => void rf.fitView({ nodes: ids.map((id) => ({ id })), duration: moveMs(300), maxZoom: 1, padding: 0.2 }), 60);
  }, [centre, commitSelecting, reveal, rf]);

  const importFiles = async (files: PickedFile[], at?: { x: number; y: number }) => {
    if (!files.length || upload) return;
    const ctrl = new AbortController();
    let job: string | null = null;
    const cancel = () => {
      ctrl.abort();
      if (job) void post(`/api/jobs/${job}/cancel`).catch(() => undefined);
    };
    const home = boardCase();
    setUpload({ text: tr("Uploading {0}…", plural(files.length, "file")), cancel });
    try {
      const batch = await uploadBatch(files, (p) => setUpload({ text: tr("Uploading {0} of {1}…", p.done, p.total), cancel }), ctrl.signal);
      job = (await post<Job>(`/api/evidence/uploads/${batch}/commit`)).id;
      setUpload({ text: tr("Importing…"), cancel });
      const done = await waitForJob<ImportReport>(job);
      void qc.invalidateQueries();
      if (done.status !== "done" || !done.result) throw new Error(done.status === "cancelled" ? tr("Import cancelled. Files imported before that are in the library.") : done.error ?? tr("Import failed"));
      const r = done.result;
      if (!useBoard.getState().loaded || boardCase() !== home || !area.current) {
        toast.info(tr("Import finished"), tr("You left the board, so the files are in the library only."));
        return;
      }
      const cards: NewCard[] = r.imported.map((i) => ({ type: i.kind === "model3d" ? "model" : "media", ref_id: i.id, data: {} }));
      if (r.duplicates.length) {
        // already in the case: use the stored item instead of importing twice
        const seen = new Set(r.imported.map((i) => i.id));
        for (const id of new Set(r.duplicates.map((d) => d.existing_id))) {
          if (seen.has(id)) continue;
          const kind = (await ask(`/api/evidence/${id}`).then((x) => x.json() as Promise<{ kind?: string }>)).kind;
          cards.push({ type: kind === "model3d" ? "model" : "media", ref_id: id, data: {} });
        }
      }
      addCards(cards, at);
      const notes = [r.duplicates.length && tr("{0} already in the library", plural(r.duplicates.length, "file")), r.skipped.length && tr("{0} skipped ({1})", plural(r.skipped.length, "file"), r.skipped[0].reason)].filter(Boolean);
      toast.success(tr("{0} added", plural(cards.length, "card")), notes.join(" · ") || undefined);
      if (r.analysis_job) void waitForJob(r.analysis_job).then(() => (useBoard.getState().loaded ? useBoard.getState().refreshInfo() : undefined));
    } catch (e) {
      if (ctrl.signal.aborted) toast.info(tr("Import cancelled"));
      else toast.error(tr("Import failed"), errorMessage(e));
    } finally {
      setUpload(null);
    }
  };

  // ---- threads
  const connect = useCallback((a: string, b: string) => {
    if (a === b || !snap.cards[a] || !snap.cards[b]) return;
    const id = newId();
    const r = RELATIONS[0];
    const t: Thread = { id, source_card: a, target_card: b, label: "", relation: r.id, color: r.color, style: r.style };
    commitSelecting((s) => ({ ...s, edges: { ...s.edges, [id]: t } }), [id]);
  }, [commitSelecting, snap.cards]);
  const onConnect = useCallback((c: Connection) => connect(c.source, c.target), [connect]);

  // ---- editing commands
  const makeGroup = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const { snap: next, id } = groupCards(useBoard.getState().snap, ids, tr("New group"), COLORS[Object.keys(snap.groups).length % COLORS.length]);
    commitSelecting(() => next, [G + id]);
  }, [commitSelecting, snap.groups]);

  const remove = useCallback(() => {
    deleteItems({ cards: selCards, groups: selGroups, edges: selEdges });
    if (active && selCards.includes(active)) setActive(null);
  }, [active, selCards, selEdges, selGroups]);

  const paste = useCallback((part: Snap, dx: number, dy: number) => {
    const r = pastePart(useBoard.getState().snap, part, dx, dy);
    commitSelecting(() => r.snap, r.ids);
  }, [commitSelecting]);
  const duplicate = useCallback(() => picked.length && paste(copyPart(snap, picked), 2 * GRID, 2 * GRID), [paste, picked, snap]);

  const doExport = async (format: "png" | "svg" | "pdf", scope: "board" | "selection") => {
    setExporting(format);
    try {
      if (!(await useBoard.getState().flush())) throw new Error(tr("The board has edits that could not be saved. Save them first."));
      const st = useBoard.getState(); // read after saving: the answer brings names and pictures of new cards
      const part = scope === "selection" ? copyPart(st.snap, picked) : st.snap;
      const { drawn, failed, png } = await drawBoard(part, st.info, kase?.name ?? tr("Board"), zone);
      const n = Object.keys(part.cards).length;
      const body = format === "svg" ? { svg: drawn.svg } : { png_base64: await png() };
      const r = await post<{ name: string; url: string }>("/api/board/export", { format, scope, cards: n, ...body });
      const a = document.createElement("a");
      a.href = `${r.url}${r.url.includes("?") ? "&" : "?"}download=true`;
      a.download = r.name;
      a.click();
      toast.success(tr("Board exported"), tr("{0} is in the exports folder{1}.", r.name, failed ? tr(". {0} could not be loaded (marked “No preview”)", plural(failed, "picture")) : ""));
    } catch (e) {
      toast.error(tr("Export failed"), errorMessage(e));
    } finally {
      setExporting(null);
    }
  };

  // ---- search
  const hits = useMemo(() => (q.trim() ? Object.values(snap.cards).filter((c) => matches(c, info[c.id], q)).sort((a, b) => a.y - b.y || a.x - b.x).map((c) => c.id) : null), [q, snap.cards, info]);
  const goHit = (i: number) => {
    if (!hits?.length) return;
    const k = (i + hits.length) % hits.length;
    setHit(k);
    selectOnly([hits[k]]);
    void rf.fitView({ nodes: [{ id: hits[k] }], duration: moveMs(300), maxZoom: 1, padding: 0.6 });
  };

  // ---- keyboard
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable=true]") || document.querySelector('[role="dialog"]')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const run = (fn: () => unknown) => {
      e.preventDefault();
      fn();
    };
    const st = useBoard.getState();
    if (mod && k === "z") run(e.shiftKey ? st.redo : st.undo);
    else if (mod && k === "y") run(st.redo);
    else if (mod && k === "a") run(() => selectOnly(Object.keys(snap.cards)));
    else if (mod && k === "d") run(duplicate);
    else if (mod && k === "g") run(() => makeGroup(selCards));
    else if (mod && k === "c") {
      if (picked.length && !window.getSelection()?.toString()) run(() => (clipboard = { case: boardCase(), part: copyPart(snap, picked), times: 0 }));
    } else if (mod && k === "v") {
      if (clipboard?.case === boardCase()) run(() => paste(clipboard!.part, ++clipboard!.times * 2 * GRID, clipboard!.times * 2 * GRID));
    } else if (!mod && (k === "delete" || k === "backspace")) {
      if (anySelected) run(remove);
    } else if (k === "escape") {
      if (from) setFrom(null);
      else if (mode === "thread") setMode("pan");
      else {
        setActive(null);
        selectOnly([]);
      }
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    const guard = (e: BeforeUnloadEvent) => {
      if (useBoard.getState().save === "saved") return;
      void useBoard.getState().flush();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("beforeunload", guard);
    };
  }, []);

  const used = useMemo(() => {
    const u: Record<string, Set<number>> = {};
    for (const c of Object.values(snap.cards)) if (c.ref_id !== null) (u[c.type] ??= new Set()).add(c.ref_id);
    return u;
  }, [snap.cards]);
  const ui = useMemo<BoardUi>(() => ({ mode, snap: grid, from, hits: hits && new Set(hits), active, setActive }), [mode, grid, from, hits, active]);
  const empty = !Object.keys(snap.cards).length;

  return (
    <BoardUiContext.Provider value={ui}>
      <div className="flex h-full flex-col">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 pt-3 pb-2">
          <div className="min-w-0">
            <h1 className="title text-[24px]">{tr("Board")}</h1>
            <div className="mt-0.5 text-xs text-muted" data-testid="board-counts">{counts(snap)}</div>
          </div>
          <SaveBadge />
          <div className="relative ms-auto w-60">
            <Search className="pointer-events-none absolute top-2 start-2.5 h-4 w-4 text-faint" />
            <input className="input pe-20 ps-8" value={q} onChange={(e) => { setQ(e.target.value); setHit(-1); }} onKeyDown={(e) => { if (e.key === "Enter") goHit(hit + (e.shiftKey ? -1 : 1)); if (e.key === "Escape") setQ(""); }} placeholder={tr("Search cards")} aria-label={tr("Search cards")} data-testid="board-search" />
            {hits && <span className="absolute top-2 end-2.5 text-xs text-muted">{hits.length ? tr("{0} of {1}", Math.max(0, hit) + 1, hits.length) : tr("none")}</span>}
          </div>
          <div className="flex gap-1">
            <IconBtn label={tr("Undo (Ctrl+Z)")} disabled={!canUndo} onClick={() => useBoard.getState().undo()} id="board-undo"><Undo2 className="h-4 w-4" /></IconBtn>
            <IconBtn label={tr("Redo (Ctrl+Y)")} disabled={!canRedo} onClick={() => useBoard.getState().redo()} id="board-redo"><Redo2 className="h-4 w-4" /></IconBtn>
          </div>
          <ExportMenu disabled={empty || !!exporting} busy={!!exporting} selection={picked.length} onExport={(f, s) => void doExport(f, s)} />
        </header>

        <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-4 py-1.5" role="toolbar" aria-label={tr("Board tools")}>
          <input ref={filesRef} type="file" multiple className="hidden" data-testid="board-file-input" onChange={(e) => { void importFiles(filesFromInput(e.target.files)); e.target.value = ""; }} />
          <Tool icon={<Images />} label={tr("From library")} onClick={() => setDialog("library")} />
          <Tool icon={<HardDriveUpload />} label={tr("From device")} onClick={() => filesRef.current?.click()} disabled={!!upload} />
          <Tool icon={<Pin />} label={tr("From pinned")} onClick={() => useUi.getState().setPinned(true)} />
          <Tool icon={<Box />} label={tr("3D model")} onClick={() => setDialog("models")} />
          <Tool icon={<User />} label={tr("Person")} onClick={() => setDialog("person")} />
          <Tool icon={<MessageSquare />} label={tr("Post")} onClick={() => setDialog("post")} />
          <Tool icon={<Link2 />} label={tr("Link")} onClick={() => setDialog("link")} />
          <Tool icon={<StickyNote />} label={tr("Note")} onClick={() => addCards([{ type: "note", ref_id: null, data: { text: "" } }])} />
          <Tool icon={<Type />} label={tr("Text")} onClick={() => addCards([{ type: "text", ref_id: null, data: { text: "", size: 22 } }])} />
          <Tool icon={<MapPin />} label={tr("Map")} onClick={() => setDialog("map")} />
          <span className="mx-1 h-5 w-px bg-line-strong" />
          <Tool icon={<Hand />} label={tr("Move")} on={mode === "pan"} onClick={() => setMode("pan")} title={tr("Drag the empty canvas to move around")} />
          <Tool icon={<MousePointer2 />} label={tr("Select")} on={mode === "select"} onClick={() => setMode("select")} title={tr("Drag a box around cards to select them")} />
          <Tool icon={<Spline />} label={tr("Thread")} on={mode === "thread"} onClick={() => setMode(mode === "thread" ? "pan" : "thread")} title={tr("Click one card, then another, to connect them")} />
          <Tool icon={<GroupIcon />} label={tr("Group")} disabled={!selCards.length} onClick={() => makeGroup(selCards)} title={tr("Put a frame around the selected cards (Ctrl+G)")} />
          <Tool icon={<Trash2 />} label={tr("Delete")} disabled={!anySelected} onClick={remove} title={tr("Delete the selection (Delete). The files stay in your library.")} />
          <span className="mx-1 h-5 w-px bg-line-strong" />
          <Tool icon={<Magnet />} label={tr("Snap")} on={grid} onClick={() => setGrid((v) => { try { localStorage.setItem("trace.boardSnap", v ? "0" : "1"); } catch { /* private mode */ } return !v; })} title={tr("Snap to the grid")} />
          <Tool icon={<Maximize />} label={tr("Fit")} disabled={empty} onClick={() => void rf.fitView({ duration: moveMs(300), padding: 0.12, maxZoom: 1.2 })} title={tr("Show the whole board")} />
        </div>

        <div className="flex min-h-0 flex-1">
          <div
            ref={area}
            className={`relative min-w-0 flex-1 ${mode === "thread" ? "[&_.react-flow__node]:!cursor-crosshair" : ""}`}
            data-testid="board-canvas"
            onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropping(false);
              const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
              void filesFromDrop(e.dataTransfer).then((f) => importFiles(f, at));
            }}
          >
            <ReactFlow<BoardNode, ThreadEdgeT> dir="ltr" ariaLabelConfig={FLOW_WORDS}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_, n) => {
                if (mode !== "thread" || n.type !== "card") return;
                if (!from) setFrom(n.id);
                else {
                  connect(from, n.id);
                  setFrom(null);
                }
              }}
              onPaneClick={() => setFrom(null)}
              connectionMode={ConnectionMode.Loose}
              connectionLineStyle={{ stroke: "#ff4d4d", strokeWidth: 2 }}
              colorMode="dark"
              style={{ background: "#141414" }}
              minZoom={0.05}
              maxZoom={3}
              fitView
              fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
              snapToGrid={grid}
              snapGrid={[GRID, GRID]}
              nodesDraggable={mode !== "thread"}
              selectionOnDrag={mode === "select"}
              panOnDrag={mode === "select" ? [1, 2] : true}
              selectionKeyCode={null}
              multiSelectionKeyCode={["Control", "Meta", "Shift"]}
              deleteKeyCode={null}
              zoomOnDoubleClick={false}
              elevateNodesOnSelect={false}
              onlyRenderVisibleElements
            >
              <Background variant={BackgroundVariant.Dots} gap={GRID} size={1} color="#363636" />
              <Controls showInteractive={false} position="bottom-left" />
              {!empty && <MiniMap pannable zoomable position="top-right" nodeColor={(n) => ((n as BoardNode).type === "group-frame" ? "transparent" : (n as BoardNode).selected ? "#ff4d4d" : "#4d4d4d")} nodeStrokeColor={(n) => { const b = n as BoardNode; return b.type === "group-frame" ? b.data.group.color : "transparent"; }} nodeStrokeWidth={6} maskColor="rgba(20,20,20,.6)" bgColor="#222222" />}
            </ReactFlow>
            {empty && !upload && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="pointer-events-auto rounded-xl border border-line bg-panel/95 p-2">
                  <EmptyState
                    title={tr("The board is empty")}
                    body={tr("Add files, people, posts and notes, then connect them. You can also drop files here.")}
                    action={<span className="flex justify-center gap-2">
                      <button className="btn btn-primary" onClick={() => setDialog("library")}><Images className="h-4 w-4" />{tr(" From library")}</button>
                      <button className="btn" onClick={() => filesRef.current?.click()}><HardDriveUpload className="h-4 w-4" />{tr(" From device")}</button>
                    </span>}
                  />
                </div>
              </div>
            )}
            {mode === "thread" && <Hint>{from ? tr("Now click the card to connect it to. Esc cancels.") : tr("Click the first card of the thread.")}</Hint>}
            {dropping && <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent/8 text-sm font-medium text-accent">{tr("Drop to import and add to the board")}</div>}
            {upload && <Hint><Loader2 className="h-3.5 w-3.5 animate-spin" />{upload.text}<button className="btn btn-sm h-6" onClick={upload.cancel}>{tr("Cancel")}</button></Hint>}
          </div>
          <Inspector snap={snap} cards={selCards} groups={selGroups} edges={selEdges} onClose={() => selectOnly([])} onDelete={remove} onDuplicate={() => void duplicate()} onGroup={() => makeGroup(selCards)} onEdit={setActive} />
        </div>
      </div>

      {(dialog === "library" || dialog === "models") && <LibraryDialog initialKind={dialog === "models" ? "model3d" : ""} used={used} onClose={() => setDialog(null)} onAdd={addCards} />}
      {dialog === "post" && <PostDialog used={used} onClose={() => setDialog(null)} onAdd={addCards} />}
      {dialog === "person" && <PersonDialog used={used} onClose={() => setDialog(null)} onAdd={addCards} />}
      {dialog === "link" && <LinkDialog used={used} onClose={() => setDialog(null)} onAdd={addCards} />}
      {dialog === "map" && <Suspense fallback={null}><MapPicker onClose={() => setDialog(null)} onPick={(p) => addCards([{ type: "map", ...p }])} /></Suspense>}
    </BoardUiContext.Provider>
  );
}

// ---------------------------------------------------------------- small parts

function Hint({ children }: { children: ReactNode }) {
  return <div className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line-strong bg-panel px-4 py-1.5 text-xs shadow-lg" role="status">{children}</div>;
}

function IconBtn({ label, onClick, disabled, children, id }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; id?: string }) {
  return <button className="btn w-8 px-0" title={label} aria-label={label} onClick={onClick} disabled={disabled} data-testid={id}>{children}</button>;
}

function Tool({ icon, label, onClick, on, disabled, title }: { icon: ReactNode; label: string; onClick: () => void; on?: boolean; disabled?: boolean; title?: string }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-pressed={on} title={title} className={`inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 [&_svg]:h-4 [&_svg]:w-4 ${on ? "bg-accent/15 text-accent" : "text-muted hover:bg-raised hover:text-fg"}`}>
      {icon} {label}
    </button>
  );
}

function SaveBadge() {
  const save = useBoard((s) => s.save);
  const error = useBoard((s) => s.saveError);
  return (
    <div className="flex items-center gap-1.5 text-xs text-muted" data-testid="board-save" data-state={save} role="status">
      {save === "saved" && <><Check className="h-3.5 w-3.5 text-ok" />{tr(" Saved")}</>}
      {(save === "saving" || save === "dirty") && <><Loader2 className="h-3.5 w-3.5 animate-spin" />{tr(" Saving…")}</>}
      {save === "error" && <span className="flex items-center gap-2 text-danger" title={error}><AlertTriangle className="h-3.5 w-3.5" />{tx(" Not saved: {0} ", <span className="max-w-60 truncate">{error}</span>)}<button className="btn btn-sm h-6" onClick={() => void useBoard.getState().flush()}>{tr("Retry")}</button></span>}
    </div>
  );
}

function ExportMenu({ disabled, busy, selection, onExport }: { disabled: boolean; busy: boolean; selection: number; onExport: (f: "png" | "svg" | "pdf", s: "board" | "selection") => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", off, true);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", off, true);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const row = (scope: "board" | "selection", label: string) => (
    <div className="flex items-center gap-1.5 px-1 py-1">
      <span className="flex-1 text-xs text-muted">{label}</span>
      {(["png", "svg", "pdf"] as const).map((f) => <button key={f} className="btn btn-sm" onClick={() => { setOpen(false); onExport(f, scope); }} data-testid={`export-${scope}-${f}`}>{f.toUpperCase()}</button>)}
    </div>
  );
  return (
    <div className="relative" ref={ref}>
      <button className="btn" disabled={disabled} onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="board-export">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}{tr(" Export image")}</button>
      {open && (
        <div className="absolute top-9 end-0 z-30 w-72 rounded-lg border border-line-strong bg-panel p-2 shadow-2xl">
          {row("board", tr("Whole board"))}
          {selection > 0 && row("selection", tr("Selected ({0})", plural(selection, "card")))}
        </div>
      )}
    </div>
  );
}

function Swatches({ value, onPick }: { value: string; onPick: (c: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {COLORS.map((c) => <button key={c} className={`h-5 w-5 rounded-full border-2 ${value === c ? "border-fg" : "border-transparent"}`} style={{ background: c }} onClick={() => onPick(c)} aria-label={tr("Colour {0}", c)} aria-pressed={value === c} />)}
      <input type="color" value={value} onChange={(e) => onPick(e.target.value)} className="h-6 w-7 cursor-pointer rounded border border-line-strong bg-transparent" aria-label={tr("Other colour")} />
    </div>
  );
}

const ALIGN: [Align, string, typeof AlignStartVertical][] = [
  ["left", tr("Align left edges"), AlignStartVertical], ["centre", tr("Align centres"), AlignCenterVertical], ["right", tr("Align right edges"), AlignEndVertical],
  ["top", tr("Align top edges"), AlignStartHorizontal], ["middle", tr("Align middles"), AlignCenterHorizontal], ["bottom", tr("Align bottom edges"), AlignEndHorizontal],
];

const FLOW_WORDS = {
  "controls.ariaLabel": tr("Zoom"), "controls.zoomIn.ariaLabel": tr("Zoom in"), "controls.zoomOut.ariaLabel": tr("Zoom out"), "controls.fitView.ariaLabel": tr("Fit"),
  "minimap.ariaLabel": tr("Overview"),
};
const TYPE_LABEL: Record<CardType, string> = { media: tr("Media"), person: tr("Person"), post: tr("Post"), link: tr("Link"), note: tr("Note"), text: tr("Text"), map: tr("Map point"), model: tr("3D model") };

function Inspector({ snap, cards, groups, edges, onClose, onDelete, onDuplicate, onGroup, onEdit }: { snap: Snap; cards: string[]; groups: string[]; edges: string[]; onClose: () => void; onDelete: () => void; onDuplicate: () => void; onGroup: () => void; onEdit: (id: string) => void }) {
  const commit = useBoard((s) => s.commit);
  const total = cards.length + groups.length + edges.length;
  const card = cards.length === 1 && total === 1 ? snap.cards[cards[0]] : undefined;
  const group = groups.length === 1 && total === 1 ? snap.groups[groups[0]] : undefined;
  const thread = edges.length === 1 && total === 1 ? snap.edges[edges[0]] : undefined;
  if (!total) return null;
  const inGroup = cards.filter((c) => Object.values(snap.groups).some((g) => g.card_ids.includes(c)));
  const title = card ? TYPE_LABEL[card.type] : group ? tr("Group") : thread ? tr("Thread") : tr("{0} selected", plural(total, "item"));

  return (
    <aside className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-s border-line bg-panel p-4 pb-20" data-testid="board-inspector">
      <div className="flex items-center"><h2 className="flex-1 text-[13px] font-semibold">{title}</h2><button className="text-faint hover:text-fg" onClick={onClose} aria-label={tr("Clear selection")}><X className="h-4 w-4" /></button></div>

      {thread && <ThreadForm key={thread.id} t={thread} />}
      {group && (
        <>
          <label><span className="label">{tr("Name")}</span><input className="input" value={group.name} maxLength={300} onChange={(e) => commit((s) => ({ ...s, groups: { ...s.groups, [group.id]: { ...s.groups[group.id], name: e.target.value } } }), `gname:${group.id}`)} data-testid="group-name" /></label>
          <div><span className="label">{tr("Colour")}</span><Swatches value={group.color} onPick={(color) => commit((s) => ({ ...s, groups: { ...s.groups, [group.id]: { ...s.groups[group.id], color } } }), `gcol:${group.id}`)} /></div>
          <p className="text-xs text-muted">{tx("{0}. Drag the frame to move them together. If you delete the frame, the cards stay.", plural(group.card_ids.length, "card"))}</p>
        </>
      )}
      {card && <CardForm key={card.id} card={card} onEdit={onEdit} />}

      {cards.length > 1 && (
        <div>
          <span className="label">{tr("Align and distribute")}</span>
          <div className="flex flex-wrap gap-1">
            {ALIGN.map(([how, label, Icon]) => <IconBtn key={how} label={label} onClick={() => commit((s) => align(s, cards, how))} id={`align-${how}`}><Icon className="h-4 w-4" /></IconBtn>)}
            <IconBtn label={tr("Equal horizontal gaps")} disabled={cards.length < 3} onClick={() => commit((s) => distribute(s, cards, "x"))} id="distribute-x"><AlignHorizontalDistributeCenter className="h-4 w-4" /></IconBtn>
            <IconBtn label={tr("Equal vertical gaps")} disabled={cards.length < 3} onClick={() => commit((s) => distribute(s, cards, "y"))} id="distribute-y"><AlignVerticalDistributeCenter className="h-4 w-4" /></IconBtn>
          </div>
        </div>
      )}

      {cards.length > 0 && (Object.keys(snap.groups).length > 0 || cards.length > 1) && (
        <div className="space-y-2">
          <span className="label">{tr("Group")}</span>
          {Object.keys(snap.groups).length > 0 && (
            <select className="input" value="" onChange={(e) => e.target.value && commit((s) => addToGroup(s, cards, e.target.value))} aria-label={tr("Move to group")}>
              <option value="">{tr("Move to group…")}</option>
              {Object.values(snap.groups).map((g) => <option key={g.id} value={g.id}>{g.name || tr("Group")}</option>)}
            </select>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button className="btn btn-sm" onClick={onGroup}><GroupIcon className="h-3.5 w-3.5" />{tr(" New group")}</button>
            {inGroup.length > 0 && <button className="btn btn-sm" onClick={() => commit((s) => ungroupCards(s, inGroup))}>{tr("Take out of group")}</button>}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-t border-line pt-4">
        {cards.length + groups.length > 0 && <button className="btn btn-sm" onClick={onDuplicate}><Copy className="h-3.5 w-3.5" />{tr(" Duplicate")}</button>}
        <button className="btn btn-sm btn-danger" onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /> {group ? tr("Remove frame") : "Delete"}</button>
      </div>
    </aside>
  );
}

function ThreadForm({ t }: { t: Thread }) {
  const commit = useBoard((s) => s.commit);
  const info = useBoard((s) => s.info);
  const cards = useBoard((s) => s.snap.cards);
  const set = (p: Partial<Thread>, merge?: string) => commit((s) => ({ ...s, edges: { ...s.edges, [t.id]: { ...s.edges[t.id], ...p } } }), merge);
  const name = (id: string) => (cards[id] ? cardTitle(cards[id], info[id]) : "");
  return (
    <>
      <p className="text-xs break-words text-muted"><span className="line-clamp-2">{name(t.source_card)}</span><span className="text-faint">{tr("to")}</span><span className="line-clamp-2">{name(t.target_card)}</span></p>
      <label><span className="label">{tr("Relation")}</span>
        <select className="input" value={t.relation} data-testid="thread-relation" onChange={(e) => {
          const r = RELATIONS.find((x) => x.id === e.target.value);
          const before = RELATIONS.find((x) => x.id === t.relation);
          // follow the relation's name unless the label was typed by hand
          set(r ? { relation: r.id, color: r.color, style: r.style, ...(!t.label || (before && [before.label, before.english].includes(t.label)) ? { label: r.label } : {}) } : { relation: "custom" });
        }}>
          {RELATIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          <option value="custom">{tr("Custom")}</option>
        </select>
      </label>
      <label><span className="label">{tr("Label")}</span><input className="input" value={t.label} maxLength={300} onChange={(e) => set({ label: e.target.value }, `label:${t.id}`)} placeholder={tr("Why are these connected?")} data-testid="thread-label-input" /></label>
      <div><span className="label">{tr("Colour")}</span><Swatches value={t.color} onPick={(color) => set({ color, relation: RELATIONS.find((r) => r.id === t.relation)?.color === color ? t.relation : "custom" }, `ecol:${t.id}`)} /></div>
      <div>
        <span className="label">{tr("Line")}</span>
        <div className="flex gap-1">{(["solid", "dashed"] as const).map((s) => <button key={s} className={`btn btn-sm flex-1 capitalize ${t.style === s ? "border-accent text-accent" : ""}`} aria-pressed={t.style === s} onClick={() => set({ style: s })}>{s === "solid" ? tr("Solid") : tr("Dashed")}</button>)}</div>
      </div>
    </>
  );
}

function CardForm({ card, onEdit }: { card: Card; onEdit: (id: string) => void }) {
  const info = useBoard((s) => s.info[card.id]);
  const ui = useUi();
  const field = (key: string, label: string, placeholder = "") => (
    <label key={key}><span className="label">{label}</span><input className="input" value={str(card.data[key])} maxLength={300} placeholder={placeholder} onChange={(e) => patchCard(card.id, { [key]: e.target.value }, `${key}:${card.id}`)} data-testid={`card-${key}`} /></label>
  );
  switch (card.type) {
    case "media": case "model":
      return (
        <>
          {field("title", tr("Title"), info?.name)}
          {info?.name && <p className="text-xs break-all text-muted">{info.name}</p>}
          {info?.sha256 && <p className="mono text-[11px] break-all text-faint">{tx("SHA-256 {0}", info.sha256)}</p>}
          {card.ref_id !== null && <button className="btn btn-sm" onClick={() => ui.setOpenEvidence(card.ref_id)}>{tr("Open file details")}</button>}
        </>
      );
    case "person":
      return <>{field("name", tr("Name"), info?.name || info?.handle)}{card.ref_id === null && field("handle", tr("Handle"))}{field("role", tr("Role"), tr("Witness, account owner…"))}</>;
    case "post":
      return <button className="btn btn-sm" onClick={() => ui.setOpenPost(card.ref_id)}>{tr("Open post")}</button>;
    case "link":
      return <>{field("title", tr("Title"), info?.title)}<p className="text-xs break-all text-muted">{str(card.data.url) || info?.url}</p></>;
    case "map":
      return <>{field("label", tr("Label"))}<p className="mono text-muted">{Number(card.data.lat).toFixed(6)}, {Number(card.data.lon).toFixed(6)}</p></>;
    case "note":
      return <button className="btn btn-sm" onClick={() => onEdit(card.id)}>{tr("Edit note")}</button>;
    case "text": {
      const size = num(card.data.size) ?? 22;
      return (
        <>
          <button className="btn btn-sm" onClick={() => onEdit(card.id)}>{tr("Edit text")}</button>
          <label><span className="label">{tx("Size: {0}", size)}</span><input type="range" min={12} max={72} value={size} className="w-full accent-[#ff4d4d]" onChange={(e) => patchCard(card.id, { size: Number(e.target.value) }, `size:${card.id}`)} /></label>
          <div><span className="label">{tr("Colour")}</span><Swatches value={str(card.data.color) || "#e6e9ee"} onPick={(color) => patchCard(card.id, { color }, `tcol:${card.id}`)} /></div>
        </>
      );
    }
  }
}
