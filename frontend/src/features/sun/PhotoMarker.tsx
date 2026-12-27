import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Check } from "lucide-react";
import { FramePick } from "@/components/FramePick";
import { Modal } from "@/components/Modal";
import { Field, Loading } from "@/components/ui";
import { caseUrl } from "@/lib/caseSwitch";
import { errorMessage } from "@/lib/format";
import { num } from "./model";
import { direction } from "./SunDial";
import type { Measured, PhotoInfo, PhotoMarks, XY } from "./types";
import { tr, tx } from "@/lib/i18n";

type Mark = "base" | "top" | "tip" | "left" | "right";
const MARKS: { k: Mark; l: string; hint: string; colour: string }[] = [
  { k: "base", l: tr("Bottom"), hint: tr("Click where the object touches the ground."), colour: "#ff4d4d" },
  { k: "top", l: tr("Top"), hint: tr("Click the top of the object, straight above the bottom."), colour: "#a9bfdc" },
  { k: "tip", l: tr("End of the shadow"), hint: tr("Click where the shadow of the top ends."), colour: "#f2d94e" },
  { k: "left", l: tr("Horizon, left"), hint: tr("Optional, but better: click the horizon near the left edge."), colour: "#f3ece4" },
  { k: "right", l: tr("Horizon, right"), hint: tr("Now click the horizon near the right edge."), colour: "#f3ece4" },
];

interface Props {
  marks: PhotoMarks;
  info: PhotoInfo | undefined;
  measured: Measured | null;
  error: unknown;
  onChange: (v: Partial<PhotoMarks>) => void;
  onOther: () => void;
  onClose: () => void;
}

export function PhotoMarker({ marks, info, measured, error, onChange, onOther, onClose }: Props) {
  const [half, setHalf] = useState<{ left: XY | null; right: XY | null }>({ left: marks.horizon?.[0] ?? null, right: marks.horizon?.[1] ?? null });
  const at: Record<Mark, XY | null> = { base: marks.base, top: marks.top, tip: marks.tip, ...half };
  const [step, setStep] = useState<Mark>(() => MARKS.find((m) => !at[m.k])?.k ?? "base");
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [glass, setGlass] = useState<XY | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<Mark | null>(null);
  const src = caseUrl(`/api/terrain/picture/${marks.evidence_id}${marks.frame !== null ? `?frame=${marks.frame}` : ""}`);
  useEffect(() => setState("loading"), [src]);

  const put = (k: Mark, p: XY | null) => {
    if (k === "left" || k === "right") {
      const next = { ...half, [k]: p };
      setHalf(next);
      onChange({ horizon: next.left && next.right ? [next.left, next.right] : null });
    } else onChange({ [k]: p });
  };
  const point = (e: PointerEvent): XY => {
    const r = box.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const near = (e: PointerEvent): Mark | null => {
    const r = box.current!.getBoundingClientRect();
    const all = MARKS.flatMap(({ k }) => (at[k] ? [[k, Math.hypot(at[k]![0] * r.width - (e.clientX - r.left), at[k]![1] * r.height - (e.clientY - r.top))] as const] : [])).sort((a, b) => a[1] - b[1]);
    return all[0]?.[1] < 11 ? all[0][0] : null;
  };
  const down = (e: PointerEvent) => {
    if (e.button) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    // a mark that is there can be moved; otherwise the asked one is set
    const k = at[step] ? near(e) ?? step : step;
    drag.current = k;
    setStep(k);
    put(k, point(e));
  };
  const up = () => {
    const k = drag.current;
    drag.current = null;
    if (!k) return;
    const i = MARKS.findIndex((m) => m.k === k);
    const next = MARKS.slice(i + 1).find((m) => !at[m.k]);
    if (next) setStep(next.k);
  };
  const nudge = (e: KeyboardEvent) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const p = at[step];
    if (!d || !p || !info) return;
    e.preventDefault();
    const by = e.shiftKey ? 10 : 1;
    put(step, [Math.min(1, Math.max(0, p[0] + (d[0] * by) / info.width)), Math.min(1, Math.max(0, p[1] + (d[1] * by) / info.height))]);
  };
  const hint = MARKS.find((m) => m.k === step)!;
  const pct = (p: XY) => ({ x: `${p[0] * 100}%`, y: `${p[1] * 100}%` });
  const line = (a: XY | null, b: XY | null, colour: string, dash?: string) => a && b && (
    <>
      <line x1={pct(a).x} y1={pct(a).y} x2={pct(b).x} y2={pct(b).y} stroke="#0b0909" strokeWidth={5} strokeOpacity={0.6} />
      <line x1={pct(a).x} y1={pct(a).y} x2={pct(b).x} y2={pct(b).y} stroke={colour} strokeWidth={2} strokeDasharray={dash} />
    </>
  );
  const zoomed = 4;
  const width = box.current?.clientWidth ?? 0;
  const height = box.current?.clientHeight ?? 0;

  return (
    <Modal title={tr("Mark the shadow")} onClose={onClose} width={1180}>
      <div className="grid gap-5 lg:grid-cols-[1fr_290px]">
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label={tr("Marks")}>
            {MARKS.map((m) => (
              <button key={m.k} role="tab" aria-selected={step === m.k} className={`btn btn-sm ${step === m.k ? "border-accent" : ""}`} onClick={() => setStep(m.k)}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: m.colour }} /> {m.l} {at[m.k] && <Check className="h-3.5 w-3.5 text-ok" aria-label={tr("marked")} />}
              </button>
            ))}
          </div>
          <div className="flex justify-center rounded-md bg-well p-2">
            {state === "loading" && <Loading label={tr("Loading the picture")} />}
            {state === "failed" && <p className="p-6 text-sm text-danger" role="alert">{tr("This picture cannot be shown.")}</p>}
            <div dir="ltr" ref={box} tabIndex={0} aria-label={tr("The photo. Click to set the chosen mark, or move it with the arrow keys.")} data-testid="photo-marks"
              className={`relative touch-none select-none ${state === "ready" ? "cursor-crosshair" : "hidden"}`} onPointerDown={down} onKeyDown={nudge}
              onPointerMove={(e) => { const p = point(e); setGlass(p); if (drag.current) put(drag.current, p); }} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setGlass(null)}>
              <img src={src} alt="" draggable={false} className="block max-h-[62vh] w-auto max-w-full" onLoad={() => setState("ready")} onError={() => setState("failed")} />
              <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden>
                {line(half.left, half.right, "#f3ece4", "6 5")}
                {line(marks.base, marks.top, "#a9bfdc")}
                {line(marks.base, marks.tip, "#f2d94e")}
                {MARKS.map((m) => at[m.k] && <circle key={m.k} cx={pct(at[m.k]!).x} cy={pct(at[m.k]!).y} r={step === m.k ? 7 : 5} fill={m.colour} fillOpacity={step === m.k ? 0.35 : 1} stroke={step === m.k ? m.colour : "#0b0909"} strokeWidth={2} />)}
              </svg>
              {glass && width > 0 && (
                <div className="pointer-events-none absolute h-32 w-32 overflow-hidden rounded-full border-2 border-fg shadow-xl" style={{ left: glass[0] > 0.5 ? 8 : undefined, right: glass[0] > 0.5 ? undefined : 8, top: 8, backgroundImage: `url("${src}")`, backgroundSize: `${width * zoomed}px ${height * zoomed}px`, backgroundPosition: `${64 - glass[0] * width * zoomed}px ${64 - glass[1] * height * zoomed}px`, backgroundRepeat: "no-repeat", backgroundColor: "#141414" }}>
                  <span className="absolute top-1/2 start-0 h-px w-full bg-accent/80" /><span className="absolute top-0 left-1/2 h-full w-px bg-accent/80" />
                </div>
              )}
            </div>
          </div>
          <p className="mt-2 text-[13px] text-muted" role="status">{hint.hint} {at[step] && tr("Arrow keys move it by one pixel.")}</p>
        </div>
        <div className="space-y-4">
          {info?.kind === "video" && <FramePick id={marks.evidence_id} frame={marks.frame ?? 0} onFrame={(frame) => { setHalf({ left: null, right: null }); setStep("base"); onChange({ frame, base: null, top: null, tip: null, horizon: null }); }} />}
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={tr("View angle, side to side (°)")}><input className="input" inputMode="decimal" value={marks.fov} onChange={(e) => onChange({ fov: e.target.value })} /></Field>
              <Field label={tr("May be off by (%)")}><input className="input" inputMode="decimal" value={marks.fovError} onChange={(e) => onChange({ fovError: e.target.value })} /></Field>
            </div>
            <p className="mt-1 text-xs text-muted">{info?.hints.fov_note ?? tr("The file does not say it. Most phones see 60° to 75° side to side, held sideways, and 45° to 55° upright.")}</p>
          </div>
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={tr("Camera looked towards (°)")}><input className="input" inputMode="decimal" value={marks.heading} placeholder={tr("Not known")} onChange={(e) => onChange({ heading: e.target.value })} /></Field>
              <Field label={tr("May be off by (°)")}><input className="input" inputMode="decimal" value={marks.headingError} onChange={(e) => onChange({ headingError: e.target.value })} /></Field>
            </div>
            <p className="mt-1 text-xs text-muted">{info?.hints.heading_note ?? tr("Optional. With it, the direction of the shadow tells morning from afternoon.")}</p>
          </div>
          <div className="border-t border-line pt-4" data-testid="photo-measured">
            {error ? <p className="text-[13px] text-danger" role="alert">{errorMessage(error)}</p> : !measured ? <p className="text-[13px] text-muted">{tr("Mark the bottom, the top and the end of the shadow to read the height of the sun.")}</p> : (
              <>
                {measured.sun_height !== undefined && <><div className="title text-[34px] tabular-nums">{tx("Sun {0}° high", measured.sun_height.toFixed(1))}</div><p className="mt-1 text-[13px] text-muted tabular-nums">{tx("Between {0}° and {1}°", measured.low?.toFixed(1), measured.high?.toFixed(1))}</p></>}
                {measured.shadow_direction !== undefined && <p className="mt-2 text-[13px] tabular-nums">{tx("Shadow points to {0}, give or take {1}°", direction(measured.shadow_direction), measured.direction_error.toFixed(0))}</p>}
                {measured.warnings.map((w) => <p key={w} className="mt-2 text-xs text-warn">{w}</p>)}
                <p className="mt-2 text-xs text-muted">{measured.method}</p>
              </>
            )}
          </div>
          {num(marks.fov) === null && <p className="text-xs text-warn">{tr("Enter the view angle as a number.")}</p>}
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <button className="btn" onClick={onOther}>{tr("Another photo")}</button>
            <button className="btn btn-primary ms-auto" onClick={onClose}>{tr("Done")}</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
