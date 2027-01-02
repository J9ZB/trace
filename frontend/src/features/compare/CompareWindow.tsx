import { useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Blend, Columns2, Contrast, Highlighter, Download, Eye, FolderOpen, Images, Loader2, Maximize2, Minimize2, Scan, SeparatorHorizontal, SeparatorVertical, X, type LucideIcon } from "lucide-react";
import { Thumb } from "@/components/evidence";
import { FramePick } from "@/components/FramePick";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { filesFromInput } from "@/features/collect/collectFiles";
import { get, post, type EvidenceDetail, type LibraryItem } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage } from "@/lib/format";
import { takeIn } from "@/lib/intake";
import { toast, useUi, type Shot } from "@/lib/stores";
import { useWindowGeometry } from "@/lib/useWindowGeometry";
import { constrain, fit, toImage, zoomAt, type View } from "@/features/viewer/viewport";
import { centred, css, toPixels, type Matrix, type Size } from "./layout";
import { tr } from "@/lib/i18n";

type Mode = "across" | "down" | "side" | "blend" | "difference" | "changes" | "blink";
const MODES: [Mode, string, LucideIcon][] = [
  ["across", tr("Slide across"), SeparatorVertical],
  ["down", tr("Slide down"), SeparatorHorizontal],
  ["side", tr("Side by side"), Columns2],
  ["blend", tr("Blend"), Blend],
  ["difference", tr("Difference"), Contrast],
  ["changes", tr("Changes"), Highlighter],
  ["blink", tr("Blink"), Eye],
];
interface LineUp {
  found: boolean;
  matches: number;
  agree: number;
  confidence: "low" | "medium" | "high" | null;
  method: string;
  matrix: Matrix | null;
}
const address = (s: Shot) => caseUrl(`/api/compare/picture/${s.id}${s.frame !== null ? `?frame=${s.frame}` : ""}`);

export function CompareWindow() {
  const pair = useUi((s) => s.compare);
  return pair ? <Frame a={pair.a} b={pair.b} /> : null;
}

function Frame({ a, b }: { a: Shot; b: Shot | null }) {
  const setCompare = useUi((s) => s.setCompare);
  const win = useWindowGeometry();
  const root = useRef<HTMLDivElement>(null);
  const mode = useRef<Mode>("across"); // stays when another frame is chosen
  const nameA = useName(a);
  const nameB = useName(b);
  useEffect(() => root.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setCompare(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCompare]);

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-label={tr("Compare two pictures")} data-testid="compare-window" className="fixed z-[60] flex flex-col overflow-hidden rounded-lg border border-line-strong bg-bg shadow-2xl shadow-black/60 outline-none" {...win.frame}>
      <div className="flex h-11 shrink-0 cursor-move items-center gap-2 border-b border-line bg-panel-2 px-3" {...win.titleBar}>
        <Images className="h-4 w-4 text-accent" aria-hidden />
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-semibold">
          <Name letter="A" text={nameA} />
          {a.frame !== null && <FrameBox shot={a} label={tr("Frame of A")} onShot={(s) => setCompare({ a: s, b })} />}
          {b && <><button className="btn btn-sm btn-ghost px-1.5" onClick={() => setCompare({ a: b, b: a })} aria-label={tr("Swap A and B")} title={tr("Swap A and B")}><ArrowLeftRight className="h-3.5 w-3.5" /></button><Name letter="B" text={nameB} />{b.frame !== null && <FrameBox shot={b} label={tr("Frame of B")} onShot={(s) => setCompare({ a, b: s })} />}</>}
        </div>
        {b && <button className="btn btn-sm" onClick={() => setCompare({ a, b: null })}>{tr("Choose another B")}</button>}
        <button className="btn btn-sm btn-ghost" onClick={win.toggleMax} aria-label={win.maxed ? tr("Restore window") : tr("Maximise window")}>{win.maxed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setCompare(null)} aria-label={tr("Close comparison")}><X className="h-4 w-4" /></button>
      </div>
      {b ? <Stage key={`${a.id}-${a.frame}-${b.id}-${b.frame}`} a={a} b={b} kept={mode} /> : <Choose a={a} onChoose={(s) => setCompare({ a, b: s })} />}
      {!win.maxed && <div className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize" {...win.corner} aria-hidden />}
    </div>
  );
}

function useName(s: Shot | null): string {
  const q = useQuery({ queryKey: ["evidence-detail", s?.id], queryFn: () => get<EvidenceDetail>(`/api/evidence/${s!.id}/detail`), enabled: !!s });
  return q.data ? `${q.data.evidence.original_name}${s?.frame != null ? tr(", frame {0}", s.frame + 1) : ""}` : "";
}

/** Another frame of the same video. */
function FrameBox({ shot, label, onShot }: { shot: Shot; label: string; onShot: (s: Shot) => void }) {
  return <span onPointerDown={(e) => e.stopPropagation()}><FramePick small label={label} id={shot.id} frame={shot.frame ?? 0} onFrame={(frame) => onShot({ id: shot.id, frame })} /></span>;
}

function Name({ letter, text }: { letter: string; text: string }) {
  return <span className="flex min-w-0 items-center gap-1.5" title={text}><span className="grid h-5 w-5 shrink-0 place-items-center rounded-sm bg-fg text-xs text-bg">{letter}</span><span className="truncate">{text}</span></span>;
}

function Choose({ a, onChoose }: { a: Shot; onChoose: (s: Shot) => void }) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(60);
  const input = useRef<HTMLInputElement>(null);
  const here = useRef(true); // a slow copy may end after this was closed or another B was picked
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const dq = useDeferredValue(q.trim());
  const list = useQuery({
    queryKey: ["evidence", "compare", dq, limit],
    queryFn: () => get<{ total: number; items: LibraryItem[] }>(`/api/evidence?limit=${limit}&desc=true&kind=image,video${dq ? `&q=${encodeURIComponent(dq)}` : ""}`),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items.filter((i) => i.id !== a.id) ?? [];
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex min-h-0 items-center justify-center bg-well p-6"><img src={address(a)} alt={tr("Picture A")} className="max-h-full max-w-full object-contain" /></div>
      <div className="flex min-h-0 flex-col p-5">
        <h2 className="title text-[28px]">{tr("Compare it with")}</h2>
        <div className="mt-4 flex gap-2">
          <button className="btn btn-primary" onClick={() => input.current?.click()}><FolderOpen className="h-4 w-4" />{tr(" Picture from this PC")}</button>
          <input ref={input} type="file" accept="image/*" hidden data-testid="compare-file" onChange={(e) => { void takeIn(filesFromInput(e.target.files), (got) => here.current && onChoose({ id: got[0].id, frame: null })); e.target.value = ""; }} />
          <input className="input flex-1" value={q} onChange={(e) => { setQ(e.target.value); setLimit(60); }} placeholder={tr("Search the library by file name")} aria-label={tr("Search the library by file name")} />
        </div>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !items.length ? (
            <EmptyState title={dq ? tr("Nothing matches") : tr("No other picture or video yet")} body={dq ? tr("Try a part of the file name.") : tr("Drop one here, or choose one from this PC.")} />
          ) : (
            <>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2">
                {items.map((i) => (
                  <button key={i.id} className="overflow-hidden rounded-md border border-line text-start hover:border-accent" title={i.original_name} onClick={() => onChoose({ id: i.id, frame: i.kind === "video" ? 0 : null })} data-testid="compare-pick">
                    <Thumb id={i.id} kind={i.kind} hasThumb={i.has_thumb} className="h-24 w-full" fit="contain" />
                    <span className="block truncate px-2 py-1.5 text-xs">{i.original_name}</span>
                  </button>
                ))}
              </div>
              {list.data!.total > list.data!.items.length && limit < 1000 && <button className="btn btn-sm mx-auto mt-3 flex" onClick={() => setLimit((l) => Math.min(1000, l + 120))}>{tr("Show more")}</button>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Stage({ a, b, kept }: { a: Shot; b: Shot; kept: { current: Mode } }) {
  const [mode, setMode] = useState<Mode>(kept.current);
  useEffect(() => void (kept.current = mode), [kept, mode]);
  const [cut, setCut] = useState(0.5); // where the slider is, as a share of the stage
  const [amount, setAmount] = useState(0.5); // how much of B is blended in
  const [sizeA, setSizeA] = useState<Size | null>(null);
  const [sizeB, setSizeB] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>({ scale: 1, x0: 0, y0: 0 });
  const [box, setBox] = useState<Size>({ w: 0, h: 0 });
  const [showB, setShowB] = useState(false);
  const [lined, setLined] = useState<LineUp | null>(null);
  const [useLine, setUseLine] = useState(false);
  const [busy, setBusy] = useState<"" | "line" | "save">("");
  const [fine, setFine] = useState(0.5); // how small a change is marked
  const [marked, setMarked] = useState<{ picture: string; share: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: "pan" | "cut"; sx: number; sy: number; v: View } | null>(null);

  const side = mode === "side";
  const pane: Size = side ? { w: box.w / 2, h: box.h } : box;
  const ready = !!(sizeA && sizeB && box.w);
  const matrix = sizeA && sizeB ? (useLine && lined?.matrix ? toPixels(lined.matrix, sizeA, sizeB) : centred(sizeA, sizeB)) : null;

  const lay = useLine ? (lined?.matrix ?? null) : null;
  useEffect(() => setMarked(null), [mode, lay, a.id, a.frame, b.id, b.frame]); // the marks belong to these two pictures only
  useEffect(() => {
    if (mode !== "changes") return;
    let here = true;
    const t = setTimeout(() => {
      post<{ picture: string; share: number }>("/api/compare/changes", { a: a.id, a_frame: a.frame, b: b.id, b_frame: b.frame, amount: fine, matrix: lay }).then(
        (r) => here && setMarked(r),
        (e) => {
          if (!here) return;
          setMarked(null);
          toast.error(tr("The changes could not be marked"), errorMessage(e));
        },
      );
    }, 200);
    return () => {
      here = false;
      clearTimeout(t);
    };
  }, [mode, fine, lay, a.id, a.frame, b.id, b.frame]);

  useLayoutEffect(() => {
    const el = stage.current!;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const refit = () => {
    if (sizeA && pane.w) setView(fit(sizeA.w, sizeA.h, pane.w, pane.h));
  };
  useEffect(refit, [sizeA, pane.w, pane.h]);
  useEffect(() => {
    if (mode !== "blink") return;
    const t = setInterval(() => setShowB((v) => !v), 700);
    return () => clearInterval(t);
  }, [mode]);
  // a wheel turn must not scroll the page behind, which needs a listener that is allowed to stop it
  const latest = useRef({ sizeA, pane });
  latest.current = { sizeA, pane };
  useEffect(() => {
    const el = stage.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { sizeA: s, pane: p } = latest.current;
      if (!s) return;
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) % p.w;
      setView((v) => constrain(zoomAt(v, Math.exp(-e.deltaY * 0.0015), x, e.clientY - r.top), s.w, s.h, p.w, p.h));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const r = stage.current!.getBoundingClientRect();
    const near = mode === "across" ? Math.abs(e.clientX - r.left - cut * box.w) : mode === "down" ? Math.abs(e.clientY - r.top - cut * box.h) : 99;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind: near < 16 ? "cut" : "pan", sx: e.clientX, sy: e.clientY, v: view };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !sizeA) return;
    const r = stage.current!.getBoundingClientRect();
    if (d.kind === "cut") setCut(Math.min(1, Math.max(0, mode === "across" ? (e.clientX - r.left) / box.w : (e.clientY - r.top) / box.h)));
    else setView(constrain({ scale: d.v.scale, x0: d.v.x0 - (e.clientX - d.sx) / d.v.scale, y0: d.v.y0 - (e.clientY - d.sy) / d.v.scale }, sizeA.w, sizeA.h, pane.w, pane.h));
  };
  const onUp = () => void (drag.current = null);

  const lineUp = async () => {
    if (lined?.found) return setUseLine((v) => !v);
    setBusy("line");
    try {
      const r = await post<LineUp>("/api/compare/line-up", { a: a.id, a_frame: a.frame, b: b.id, b_frame: b.frame });
      setLined(r);
      setUseLine(r.found);
    } catch (e) {
      toast.error(tr("The pictures could not be lined up"), errorMessage(e));
    }
    setBusy("");
  };
  const save = async () => {
    setBusy("save");
    // the slider stands somewhere on the screen; the saved picture has the size of A
    const [x, y] = toImage(view, cut * box.w, cut * box.h);
    const at = mode === "across" ? x / sizeA!.w : mode === "down" ? y / sizeA!.h : mode === "changes" ? fine : amount;
    try {
      const r = await post<{ name: string }>("/api/compare/export", { a: a.id, a_frame: a.frame, b: b.id, b_frame: b.frame, mode, amount: Math.min(1, Math.max(0, at)), matrix: useLine ? lined?.matrix : null });
      const link = document.createElement("a");
      link.href = caseUrl(`/api/compare/exports/${r.name}`);
      link.download = r.name;
      link.click();
      toast.success(tr("Comparison saved"), tr("{0} is in the exports folder too.", r.name));
    } catch (e) {
      toast.error(tr("The comparison could not be saved"), errorMessage(e));
    }
    setBusy("");
  };

  const sheet = (which: "a" | "b") => (
    <div className="absolute top-0 start-0 origin-top-left" style={{ width: sizeA?.w, height: sizeA?.h, transform: `scale(${view.scale}) translate(${-view.x0}px, ${-view.y0}px)`, imageRendering: view.scale > 3 ? "pixelated" : undefined }}>
      <img
        src={address(which === "a" ? a : b)}
        alt={which === "a" ? tr("Picture A") : tr("Picture B")}
        draggable={false}
        className="absolute top-0 start-0 max-w-none origin-top-left select-none"
        style={which === "b" && matrix ? { transform: css(matrix) } : undefined}
        onLoad={(e) => (which === "a" ? setSizeA : setSizeB)({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        onError={() => setFailed(true)}
      />
    </div>
  );
  const pct = `${cut * 100}%`;
  const clipA = mode === "across" ? `inset(0 calc(100% - ${pct}) 0 0)` : mode === "down" ? `inset(0 0 calc(100% - ${pct}) 0)` : undefined;
  const clipB = mode === "across" ? `inset(0 0 0 ${pct})` : mode === "down" ? `inset(${pct} 0 0 0)` : undefined;
  const note = lined && (lined.found ? (useLine ? tr("Lined up: {0} of {1} matching points agree, {2} confidence.", lined.agree, lined.matches, lined.confidence) : "") : tr("These pictures are too different to line up automatically."));

  return (
    <>
      <div dir="ltr"
        ref={stage}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-well ${mode === "across" ? "cursor-ew-resize" : mode === "down" ? "cursor-ns-resize" : "cursor-grab active:cursor-grabbing"}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        data-testid="compare-stage"
        data-ready={ready ? "1" : "0"}
        data-lined={useLine ? "1" : "0"}
      >
        <div className="isolate" style={{ visibility: ready ? "visible" : "hidden" }}>
          <div className="absolute top-0 bottom-0 start-0 overflow-hidden" style={{ width: pane.w, clipPath: clipA, visibility: mode === "blink" && showB ? "hidden" : undefined }}>{sheet("a")}</div>
          <div className="absolute top-0 bottom-0 overflow-hidden" style={{ left: side ? pane.w : 0, width: pane.w, clipPath: clipB, opacity: mode === "blend" ? amount : 1, mixBlendMode: mode === "difference" ? "difference" : undefined, visibility: mode === "changes" || (mode === "blink" && !showB) ? "hidden" : undefined }}>{sheet("b")}</div>
          {mode === "changes" && marked && (
            <div className="absolute inset-0 overflow-hidden">
              <img src={marked.picture} alt={tr("Changes between A and B")} draggable={false} data-testid="changes" className="absolute top-0 start-0 max-w-none origin-top-left select-none" style={{ width: sizeA?.w, height: sizeA?.h, transform: `scale(${view.scale}) translate(${-view.x0}px, ${-view.y0}px)` }} />
            </div>
          )}
        </div>
        {!ready && (failed ? <ErrorState error={new Error(tr("One of the pictures could not be opened"))} /> : <Loading label={tr("Opening both pictures")} />)}
        {ready && (mode === "across" || mode === "down") && (
          <div
            role="slider"
            tabIndex={0}
            aria-label={tr("Slider between A and B")}
            aria-orientation={mode === "across" ? "horizontal" : "vertical"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(cut * 100)}
            onKeyDown={(e) => {
              const by = { ArrowLeft: -0.02, ArrowUp: -0.02, ArrowRight: 0.02, ArrowDown: 0.02 }[e.key];
              if (by === undefined) return;
              e.preventDefault();
              setCut((c) => Math.min(1, Math.max(0, c + by)));
            }}
            className="absolute grid place-items-center"
            style={mode === "across" ? { left: pct, top: 0, bottom: 0, width: 32, marginLeft: -16 } : { top: pct, left: 0, right: 0, height: 32, marginTop: -16 }}
          >
            <span className={`absolute bg-fg ${mode === "across" ? "inset-y-0 w-0.5" : "inset-x-0 h-0.5"}`} />
            <span className="relative grid h-8 w-8 place-items-center rounded-full border-2 border-fg bg-lamp text-fg">{mode === "across" ? <SeparatorVertical className="h-4 w-4" /> : <SeparatorHorizontal className="h-4 w-4" />}</span>
          </div>
        )}
        {ready && side && <div className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: pane.w - 1 }} />}
        {ready && <Corner className="top-3 start-3" letter={mode === "blink" && showB ? "B" : "A"} />}
        {ready && mode !== "blink" && mode !== "changes" && <Corner className={mode === "down" ? "bottom-3 start-3" : "top-3 end-3"} letter="B" />}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-panel px-3 py-2" role="toolbar" aria-label={tr("Compare")}>
        {MODES.map(([m, label, Icon]) => (
          <button key={m} className={`btn btn-sm ${mode === m ? "border-accent text-accent" : ""}`} aria-pressed={mode === m} onClick={() => setMode(m)}><Icon className="h-4 w-4" /> {label}</button>
        ))}
        {mode === "blend" && <label className="ms-2 flex w-52 items-center gap-2 text-[13px] text-muted">A<input type="range" min={0} max={1} step={0.01} value={amount} onChange={(e) => setAmount(Number(e.target.value))} aria-label={tr("Opacity of B")} className="min-w-0 flex-1 accent-[var(--color-accent)]" />B</label>}
        {mode === "changes" && (
          <>
            <label className="ms-2 flex items-center gap-2 text-[13px] text-muted">{tr("Small changes too")}<input type="range" min={0} max={1} step={0.05} value={fine} onChange={(e) => setFine(Number(e.target.value))} className="w-28 accent-[var(--color-accent)]" /></label>
            {marked && <span className="text-xs text-muted" data-testid="changed-share" title={tr("Light, shadows and a slightly different angle also count as changes. Line up the pictures first.")}>{tr("{0}% of the picture is different. Yellow is a small change, red a large one.", (marked.share * 100).toFixed(1))}</span>}
          </>
        )}
        <span className="mx-1 h-5 w-px bg-line" />
        <button className={`btn btn-sm ${useLine ? "border-accent text-accent" : ""}`} aria-pressed={useLine} disabled={!ready || !!busy || lined?.found === false} onClick={() => void lineUp()} title={tr("Move and stretch B so that it matches A. Works best when both were taken from nearly the same spot")}>
          {busy === "line" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scan className="h-4 w-4" />}{tr(" Line up")}
        </button>
        {note && <span className={`text-xs ${lined?.found ? "text-muted" : "text-warn"}`} title={lined?.method} data-testid="line-note">{note}</span>}
        <span className="ms-auto flex items-center gap-1.5">
          <button className="btn btn-sm btn-ghost" onClick={refit}>{tr("Fit")}</button>
          {mode !== "blink" && <button className="btn btn-sm" disabled={!ready || !!busy} onClick={() => void save()}>{busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}{tr(" Save picture")}</button>}
        </span>
      </div>
    </>
  );
}

function Corner({ letter, className }: { letter: string; className: string }) {
  return <span className={`pointer-events-none absolute grid h-7 w-7 place-items-center rounded-sm bg-fg text-sm font-semibold text-bg ${className}`}>{letter}</span>;
}
