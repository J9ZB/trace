import { useCallback, useEffect, useRef } from "react";
import { Pause, Play, Repeat, Square } from "lucide-react";
import { toast } from "@/lib/stores";
import type { Selection } from "./Plot";
import { fmtHz, fmtTime } from "./scale";
import { useLive } from "./store";
import { isolate, tr, tx } from "@/lib/i18n";

interface Props {
  src: string;
  duration: number;
  selection: Selection | null;
  loop: boolean;
  onLoop: (v: boolean) => void;
  rate: number;
  onRate: (v: number) => void;
  listen: "A" | "B";
  onListen: ((v: "A" | "B") => void) | null;
  onClearSelection: () => void;
  onZoomSelection: () => void;
}

/** Owns the audio element. `seek` and `toggle` are used by the page and its shortcuts. */
export function usePlayer(src: string, duration: number, offset: number, selection: Selection | null, loop: boolean, rate: number) {
  const el = useRef<HTMLAudioElement | null>(null);
  const live = useRef({ selection, loop, offset, duration });
  live.current = { selection, loop, offset, duration };
  if (!el.current && typeof Audio !== "undefined") {
    el.current = new Audio();
    el.current.preload = "metadata";
  }

  const place = useCallback((t: number) => {
    const a = el.current!;
    const set = () => (a.currentTime = Math.max(0, t + live.current.offset));
    if (a.readyState >= 1) set();
    else a.addEventListener("loadedmetadata", set, { once: true });
  }, []);

  useEffect(() => {
    const a = el.current!;
    let raf = 0;
    const tick = () => {
      let t = a.currentTime - live.current.offset;
      const s = live.current.selection;
      if (live.current.loop && s && !a.paused && (t >= s.t1 || t < s.t0 - 0.05)) {
        a.currentTime = Math.max(0, s.t0 + live.current.offset);
        t = s.t0;
      }
      useLive.getState().set({ time: Math.min(live.current.duration, Math.max(0, t)) });
      if (!a.paused) raf = requestAnimationFrame(tick);
    };
    const start = () => {
      useLive.getState().set({ playing: true });
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const stop = () => useLive.getState().set({ playing: false });
    const ended = () => {
      const { selection: s, loop } = live.current;
      if (!loop || !s) return stop();
      // the selection reaches the end of the sound: the browser stopped before the loop could jump back
      a.currentTime = Math.max(0, s.t0 + live.current.offset);
      a.play().catch(stop);
    };
    const failed = () => {
      stop();
      if (a.error && a.getAttribute("src")) toast.error(tr("This sound cannot be played"), a.error.message);
    };
    a.addEventListener("play", start);
    a.addEventListener("pause", stop);
    a.addEventListener("ended", ended);
    a.addEventListener("error", failed);
    a.addEventListener("timeupdate", tick); // keeps the loop working while the window is hidden
    return () => {
      cancelAnimationFrame(raf);
      a.removeEventListener("play", start);
      a.removeEventListener("pause", stop);
      a.removeEventListener("ended", ended);
      a.removeEventListener("error", failed);
      a.removeEventListener("timeupdate", tick);
      a.pause();
      a.removeAttribute("src");
      a.load();
      useLive.getState().set({ time: 0, playing: false, cursor: null });
    };
  }, []);

  // another channel, edit or source: carry on from the same moment
  useEffect(() => {
    const a = el.current!;
    const { time, playing } = useLive.getState();
    a.src = src;
    a.playbackRate = a.defaultPlaybackRate = rate;
    place(time);
    if (playing) void a.play().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
  useEffect(() => {
    el.current!.playbackRate = el.current!.defaultPlaybackRate = rate;
  }, [rate]);
  useEffect(() => {
    if (useLive.getState().time > 0) place(useLive.getState().time);
  }, [offset, place]);

  const seek = useCallback(
    (t: number) => {
      const x = Math.min(live.current.duration, Math.max(0, t));
      place(x);
      useLive.getState().set({ time: x });
    },
    [place],
  );
  const toggle = useCallback(() => {
    const a = el.current!;
    if (!a.paused) return a.pause();
    const s = live.current.selection;
    const { time } = useLive.getState();
    if (s && (time < s.t0 || time >= s.t1)) seek(s.t0);
    else if (time >= live.current.duration - 0.01) seek(0);
    a.play().catch((e: Error) => e.name !== "AbortError" && toast.error(tr("This sound cannot be played"), e.message));
  }, [seek]);
  const stop = useCallback(() => {
    el.current!.pause();
    seek(live.current.selection?.t0 ?? 0);
  }, [seek]);
  return { seek, toggle, stop };
}

function Clock({ duration }: { duration: number }) {
  const time = useLive((s) => s.time);
  return (
    <span className="tabular-nums" dir="ltr" data-testid="clock">
      <b className="text-[15px] font-semibold">{fmtTime(time)}</b> <span className="text-muted">/ {fmtTime(duration)}</span>
    </span>
  );
}

function Readout() {
  const c = useLive((s) => s.cursor);
  return (
    <span className="ms-auto min-w-64 text-end text-muted tabular-nums" data-testid="readout">
      {c ? `${fmtTime(c.t)}   ${fmtHz(c.f)}   ${c.db === null ? tr("no sound") : isolate(`${c.db.toFixed(1)} dBFS`)}` : ""}
    </span>
  );
}

export function PlayerBar(p: Props & { toggle: () => void; stop: () => void }) {
  const playing = useLive((s) => s.playing);
  const s = p.selection;
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line bg-panel px-3 text-[12px]">
      <button className="btn btn-primary w-9 px-0" onClick={p.toggle} aria-label={playing ? tr("Pause") : tr("Play")} title={tr("{0} (Space)", playing ? tr("Pause") : tr("Play"))}>
        {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </button>
      <button className="btn btn-ghost w-8 px-0" onClick={p.stop} aria-label={tr("Stop")} title={tr("Stop and go back")}>
        <Square className="h-3.5 w-3.5 fill-current" />
      </button>
      <Clock duration={p.duration} />
      <select className="input ms-1 h-7 w-20" aria-label={tr("Playback speed")} value={p.rate} onChange={(e) => p.onRate(Number(e.target.value))}>
        {[0.25, 0.5, 0.75, 1, 1.5, 2].map((r) => (
          <option key={r} value={r}>
            {r}×
          </option>
        ))}
      </select>
      {p.onListen && (
        <div className="flex rounded-md border border-line-strong p-0.5" role="group" aria-label={tr("Listen to")}>
          {(["A", "B"] as const).map((k) => (
            <button key={k} aria-pressed={p.listen === k} title={tr("Listen to {0}", k)} onClick={() => p.onListen!(k)} className={`h-6 w-7 rounded text-[12px] ${p.listen === k ? "bg-accent/15 text-accent" : "text-muted hover:text-fg"}`}>
              {k}
            </button>
          ))}
        </div>
      )}
      {s && (
        <div className="ms-1 flex items-center gap-1 rounded-md border border-line-strong bg-bg py-0.5 pe-0.5 ps-2.5" data-testid="selection">
          <span className="whitespace-nowrap tabular-nums">
            {tx("{0} to {1}, {2} to {3}", fmtTime(s.t0, 0.01), fmtTime(s.t1, 0.01), fmtHz(Math.round(s.f0)), fmtHz(Math.round(s.f1)))}
          </span>
          <button className={`btn btn-ghost btn-sm ${p.loop ? "bg-accent/15 text-accent" : ""}`} aria-pressed={p.loop} onClick={() => p.onLoop(!p.loop)} title={tr("Repeat the selected time")}>
            <Repeat className="h-3.5 w-3.5" />{tr(" Loop")}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={p.onZoomSelection}>
            {tr("Zoom to it")}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={p.onClearSelection} title={tr("Clear the selection (Esc)")}>
            {tr("Clear")}
          </button>
        </div>
      )}
      <Readout />
    </div>
  );
}
