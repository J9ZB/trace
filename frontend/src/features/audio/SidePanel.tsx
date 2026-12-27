import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crosshair, Download, FileDown, Trash2 } from "lucide-react";
import { api, get, post } from "@/lib/api";
import { toast } from "@/lib/stores";
import { errorMessage, formatBytes, shortHash } from "@/lib/format";
import { LineChart } from "./LineChart";
import type { Selection } from "./Plot";
import { fmtHz, fmtTime } from "./scale";
import { useLive } from "./store";
import { query, useDebounced, type Annotation, type AudioItem, type Channel, type Exported, type Settings, type SoundInfo, type Spectrum } from "./types";
import { isolate, tr, tx } from "@/lib/i18n";

/** Spectrum at the playhead, or the average over the selected time. */
export function SpectrumPanel({ id, sound, channel, settings, selection, onExported }: { id: number; sound: SoundInfo; channel: Channel; settings: Settings; selection: Selection | null; onExported: (e: Exported) => void }) {
  const coarse = useLive((s) => (s.playing ? Math.round(s.time * 3) / 3 : s.time));
  const time = useDebounced(coarse, 80);
  const [busy, setBusy] = useState(false);
  const args = {
    t0: Math.min(selection ? selection.t0 : time, sound.duration),
    t1: selection ? selection.t1 : undefined,
    win: settings.win,
    window: settings.window,
    channel: sound.channels === 1 ? "mono" : channel,
    recipe: sound.recipe.length ? sound.recipe : undefined,
  };
  const { data, error } = useQuery<Spectrum>({
    queryKey: ["audio-spectrum", sound.key, args],
    queryFn: () => get<Spectrum>(`/api/audio/${id}/spectrum?${query(args)}`),
    placeholderData: (prev, pq) => (pq?.queryKey[1] === sound.key ? prev : undefined),
    staleTime: Infinity,
    gcTime: 30_000,
    retry: false,
  });
  const x = data ? data.db.map((_, i) => i * data.bin_hz) : [];
  return (
    <div className="space-y-3 text-[12.5px]" data-testid="spectrum-panel">
      <p className="text-muted">{selection ? tr("Average from {0} to {1}", fmtTime(selection.t0), fmtTime(selection.t1)) : tr("At the playhead, {0}", fmtTime(args.t0))}</p>
      {error && <p className="text-danger">{errorMessage(error)}</p>}
      {data && (
        <>
          <LineChart label={tr("Level by frequency")} logX height={210} x={x} series={[{ name: tr("Level"), color: "#199e90", y: data.db }]} fmtX={(f) => (f >= 1000 ? `${+(f / 1000).toFixed(2)}k` : `${Math.round(f)}`)} fmtY={(v) => `${Math.round(v)}`} marks={[...data.peaks].sort((a, b) => b.db - a.db).slice(0, 3).map((p) => ({ x: p.freq, y: p.db, label: fmtHz(p.freq) }))} />
          <p className="text-xs text-faint">{tx("Hz across (log), dBFS up. One bin is {0} Hz.", data.bin_hz.toFixed(2))}</p>
          <table className="w-full tabular-nums">
            <thead>
              <tr className="text-start text-xs text-muted">
                <th className="py-1 font-medium">{tr("Peak")}</th>
                <th className="py-1 text-end font-medium">{tr("Level")}</th>
                <th className="py-1 text-end font-medium">{tr("Stands out by")}</th>
              </tr>
            </thead>
            <tbody>
              {data.peaks.map((p) => (
                <tr key={p.freq} className="border-t border-line">
                  <td className="py-1">{tx("{0} Hz", p.freq.toFixed(2))}</td>
                  <td className="py-1 text-end">{tx("{0} dBFS", p.db.toFixed(1))}</td>
                  <td className="py-1 text-end">{tx("{0} dB", p.prominence.toFixed(1))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.peaks.length && <p className="text-muted">{tr("No clear peaks here.")}</p>}
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                onExported(await post<Exported>(`/api/audio/${id}/export/spectrum`, { ...args, recipe: sound.recipe }));
              } catch (e) {
                toast.error(tr("Export failed"), errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Download className="h-3.5 w-3.5" />{tr(" Save as CSV")}
          </button>
        </>
      )}
    </div>
  );
}

const SHAPE: Record<string, string> = { line: tr("Line"), free: tr("Free line"), rect: tr("Box"), note: tr("Note"), measure: tr("Measurement") };

function MarkRow({ a, id, onGo }: { a: Annotation; id: number; onGo: (a: Annotation) => void }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState(a.label);
  useEffect(() => setLabel(a.label), [a.label]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["audio-annotations", id] });
  const save = async (patch: { label?: string; color?: string }) => {
    try {
      await api(`/api/audio/${id}/annotations/${a.id}`, { method: "PATCH", json: patch });
    } catch (e) {
      setLabel(a.label);
      toast.error(tr("Could not save the label"), errorMessage(e));
    }
    await refresh();
  };
  return (
    <li className="border-b border-line py-2" data-testid="mark-row">
      <div className="flex items-center gap-2">
        <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: a.color }} />
        <input className="input h-7 flex-1" value={label} placeholder={SHAPE[a.shape]} aria-label={tr("Label of {0}", SHAPE[a.shape].toLowerCase())} maxLength={200} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={() => label !== a.label && void save({ label })} />
        <button className="btn btn-ghost btn-sm" title={tr("Go to it")} aria-label={tr("Go to it")} onClick={() => onGo(a)}>
          <Crosshair className="h-3.5 w-3.5" />
        </button>
        <button
          className="btn btn-ghost btn-sm"
          title={tr("Delete")}
          aria-label={tr("Delete drawing")}
          onClick={async () => {
            try {
              await post(`/api/audio/${id}/annotations/delete`, { ids: [a.id] });
            } catch (e) {
              toast.error(tr("Could not delete"), errorMessage(e));
            }
            await refresh();
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      <p className="mt-1 ps-5 text-xs text-muted tabular-nums">
        {fmtTime(a.t_start)}
        {a.t_end > a.t_start && tr(" to {0}", fmtTime(a.t_end))} · {fmtHz(a.f_low)}
        {a.f_high > a.f_low && tr(" to {0}", fmtHz(a.f_high))}
        {a.shape === "measure" && ` · ${isolate(`Δt ${(a.t_end - a.t_start).toFixed(4)} s · Δf ${fmtHz(a.f_high - a.f_low)}`)}`}
      </p>
    </li>
  );
}

export function MarksPanel({ id, list, onGo }: { id: number; list: Annotation[]; onGo: (a: Annotation) => void }) {
  if (!list.length) return <p className="text-[12.5px] text-muted">{tr("Nothing drawn yet. Pick a drawing tool on the left of the spectrogram, then drag on the picture.")}</p>;
  return <ul>{list.map((a) => <MarkRow key={a.id} a={a} id={id} onGo={onGo} />)}</ul>;
}

export function InfoPanel({ item, sound }: { item: AudioItem; sound: SoundInfo }) {
  const rows: [string, string][] = [
    [tr("File"), item.name],
    [tr("Size"), formatBytes(item.size)],
    [tr("Duration"), fmtTime(sound.duration)],
    [tr("Codec"), sound.codec ?? "unknown"],
    [tr("Sample format"), sound.sample_fmt ?? "unknown"],
    [tr("Bit rate"), sound.bit_rate ? `${Math.round(sound.bit_rate / 1000)} kbit/s` : "unknown"],
    [tr("Sample rate"), tr("{0} Hz", sound.sample_rate.toLocaleString("en-US"))],
    [tr("Nyquist limit"), fmtHz(sound.sample_rate / 2)],
    [tr("Channels"), sound.channels > 2 && sound.layout ? `${sound.channels} (${sound.layout})` : String(sound.channels)],
    [tr("Sound tracks in file"), String(sound.streams)],
  ];
  const late = sound.start_offset ?? 0;
  if (Math.abs(late) >= 0.01) rows.push([tr("Sound starts"), tr("{0} s {1} the picture", Math.abs(late).toFixed(3), late > 0 ? tr("after") : tr("before"))]);
  return (
    <div className="text-[12.5px]">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="text-end break-all tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-muted">{tr("SHA-256")}</p>
      <p className="mono break-all">{item.sha256}</p>
      {sound.warning && <p className="mt-3 text-warn">{sound.warning}</p>}
      <p className="mt-3 text-xs text-muted">{tr("A recording cannot hold sound above its Nyquist limit, half the sample rate. If the picture ends well below it, run “Resampling check” under Analyse.")}</p>
    </div>
  );
}

export function ExportsPanel({ list }: { list: Exported[] }) {
  if (!list.length) return <p className="text-[12.5px] text-muted">{tr("Files you save here appear in this list. They go to the exports folder, with their hash in the log.")}</p>;
  return (
    <ul data-testid="audio-exports">
      {list.map((e) => (
        <li key={e.name} className="flex items-center gap-2 border-b border-line py-2 text-[12.5px]">
          <div className="min-w-0 flex-1">
            <p className="truncate" title={e.name}>{e.name}</p>
            <p className="text-xs text-muted tabular-nums">
              {formatBytes(e.size)} · <span className="font-mono" title={e.sha256}>{shortHash(e.sha256)}</span>
            </p>
          </div>
          <a className="btn btn-sm" href={e.url} download={e.name} aria-label={tr("Download {0}", e.name)} title={tr("Download")}>
            <FileDown className="h-3.5 w-3.5" />
          </a>
        </li>
      ))}
    </ul>
  );
}
