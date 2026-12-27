import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { clampRange } from "./scale";
import { LEFT, Playhead, useSize } from "./Plot";
import { useLive } from "./store";
import { usePrepared, useWaveform, type AudioItem, type Channel, type SoundInfo, type Wave } from "./types";
import { tr } from "@/lib/i18n";

const NO_EDITS: never[] = [];

function draw(c: HTMLCanvasElement, wave: Wave | undefined, left: number, t0: number, t1: number, color: string) {
  const dpr = window.devicePixelRatio || 1;
  const [w, h] = [c.clientWidth, c.clientHeight];
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!wave) return;
  const plot = w - left;
  let top = 0;
  for (let i = 0; i < wave.cols; i++) {
    const [a, b] = [wave.data[3 * i], wave.data[3 * i + 1]];
    if (a === a) top = Math.max(top, Math.abs(a), Math.abs(b));
  }
  const k = (h / 2 - 2) / Math.max(top, 1e-4);
  const x = (i: number) => left + ((wave.t0 + (i / wave.cols) * (wave.t1 - wave.t0) - t0) / (t1 - t0)) * plot;
  const dx = Math.max(1, x(1) - x(0));
  g.beginPath();
  g.rect(left, 0, plot, h);
  g.clip();
  for (const [alpha, lo, hi] of [[0.5, 0, 1], [1, 2, 2]] as const) {
    g.fillStyle = color;
    g.globalAlpha = alpha;
    for (let i = 0; i < wave.cols; i++) {
      const p = lo === hi ? -wave.data[3 * i + 2] : wave.data[3 * i + lo];
      const q = wave.data[3 * i + hi];
      if (p !== p) continue;
      g.fillRect(x(i), h / 2 - q * k, dx, Math.max(1, (q - p) * k));
    }
  }
}

function WaveCanvas({ wave, view, color, left = LEFT }: { wave: Wave | undefined; view: { t0: number; t1: number }; color: string; left?: number }) {
  const [box, size] = useSize<HTMLDivElement>();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current && size.w) draw(ref.current, wave, left, view.t0, view.t1, color);
  }, [wave, view.t0, view.t1, size, color, left]);
  return (
    <div dir="ltr" ref={box} className="absolute inset-0">
      <canvas ref={ref} className="h-full w-full" />
    </div>
  );
}

/** Waveform of the part in view. Click: move the playhead. */
export function WaveLane({ id, sound, channel, view, width, onSeek }: { id: number; sound: SoundInfo; channel: Channel; view: { t0: number; t1: number }; width: number; onSeek: (t: number) => void }) {
  const { data } = useWaveform(id, sound, channel, view.t0, view.t1, width);
  return (
    <div
      className="relative h-16 shrink-0 cursor-pointer border-b border-line"
      data-testid="waveform"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(view.t0 + Math.min(1, Math.max(0, (e.clientX - r.left - LEFT) / width)) * (view.t1 - view.t0));
      }}
    >
      <WaveCanvas wave={data} view={view} color="#7dd3c8" />
      <span className="absolute top-1/2 start-2 -translate-y-1/2 text-xs text-faint">{tr("Wave")}</span>
      <Playhead view={view} width={width} />
    </div>
  );
}

/** The whole sound with the part in view. Drag the window, or click to jump. */
export function Overview({ id, sound, channel, view, width, onRange }: { id: number; sound: SoundInfo; channel: Channel; view: { t0: number; t1: number }; width: number; onRange: (t0: number, t1: number) => void }) {
  const all = { t0: 0, t1: sound.duration };
  const { data } = useWaveform(id, sound, channel, 0, sound.duration, width);
  const grab = useRef<number | null>(null);
  const len = view.t1 - view.t0;
  const t = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - r.left - LEFT) / width) * sound.duration;
  };
  const go = (x: number) => onRange(...clampRange(x, x + len, 0, sound.duration, 0.001));
  return (
    <div
      className="relative h-9 shrink-0 cursor-grab touch-none border-b border-line bg-bg active:cursor-grabbing"
      data-testid="overview"
      title={tr("Whole sound. Drag to move the view.")}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const x = t(e);
        const inside = x >= view.t0 && x <= view.t1;
        grab.current = inside ? x - view.t0 : len / 2;
        if (!inside) go(x - len / 2);
      }}
      onPointerMove={(e) => grab.current !== null && go(t(e) - grab.current)}
      onPointerUp={() => (grab.current = null)}
      onPointerCancel={() => (grab.current = null)}
    >
      <WaveCanvas wave={data} view={all} color="#a3a3a3" />
      <span className="absolute top-1/2 start-2 -translate-y-1/2 text-xs text-faint">{tr("Whole")}</span>
      <div className="pointer-events-none absolute inset-y-0 border-x border-accent bg-accent/12" style={{ left: LEFT + (view.t0 / sound.duration) * width, width: Math.max(2, (len / sound.duration) * width) }} />
      <Playhead view={all} width={width} />
    </div>
  );
}

export function TrackLane({ item, view, width, onOpen, onRemove }: { item: AudioItem; view: { t0: number; t1: number }; width: number; onOpen: () => void; onRemove: () => void }) {
  const p = usePrepared(item.id, NO_EDITS);
  const { data } = useWaveform(item.id, p.sound, "mono", view.t0, view.t1, width);
  return (
    <div className="group relative h-14 shrink-0 border-t border-line" data-testid="track-lane">
      <WaveCanvas wave={data} view={view} color="#b5b5b5" />
      <Playhead view={view} width={width} />
      <div className="absolute top-1 start-[72px] flex items-center gap-1 rounded bg-black/70 px-2 py-0.5 text-xs">
        <span className="max-w-60 truncate">{item.name}</span>
        <span className="text-faint">{p.loading ? tr("preparing…") : p.error ? String(p.error.message) : ""}</span>
        <button className="ms-1 text-accent hover:underline" onClick={onOpen}>
          {tr("Open")}
        </button>
        <button className="text-muted hover:text-fg" aria-label={tr("Remove track {0}", item.name)} onClick={onRemove}>
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

/** Peak (thin line) and RMS (bar) at the playhead, from the waveform. */
export function LevelMeter({ id, sound, channel, view, width }: { id: number; sound: SoundInfo; channel: Channel; view: { t0: number; t1: number }; width: number }) {
  const { data } = useWaveform(id, sound, channel, view.t0, view.t1, width);
  const time = useLive((s) => s.time);
  let peak = -Infinity;
  let rms = -Infinity;
  if (data) {
    const i = Math.floor(((time - data.t0) / (data.t1 - data.t0)) * data.cols);
    if (i >= 0 && i < data.cols && data.data[3 * i] === data.data[3 * i]) {
      peak = 20 * Math.log10(Math.max(Math.abs(data.data[3 * i]), Math.abs(data.data[3 * i + 1])));
      rms = 20 * Math.log10(data.data[3 * i + 2]);
    }
  }
  const pct = (v: number) => `${Math.min(100, Math.max(0, ((v + 72) / 72) * 100))}%`;
  return (
    <div className="flex h-full flex-col" data-testid="level-meter" title={tr("Level at the playhead. Bar: RMS, line: peak")}>
      <div className="relative w-3 flex-1 overflow-hidden rounded-sm bg-raised">
        <div className="absolute inset-x-0 bottom-0 bg-accent" style={{ height: pct(rms) }} />
        <div className={`absolute inset-x-0 h-0.5 ${peak > -0.1 ? "bg-danger" : "bg-white"}`} style={{ bottom: pct(peak) }} />
      </div>
      <div className="h-6 pt-1.5 text-center text-[11px] text-faint tabular-nums">{Number.isFinite(peak) ? Math.round(peak) : "–"}</div>
    </div>
  );
}

