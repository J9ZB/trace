import { useRef, useState, type ReactNode } from "react";
import { Download, Eye, EyeOff, FlaskConical, Globe, Trash2, Upload } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { PinButton } from "@/features/pinned/PinButton";
import { api, post } from "@/lib/api";
import { toast } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { LineChart } from "./LineChart";
import { MainsMap } from "./MainsMap";
import { signed, fmtHz, fmtTime } from "./scale";
import type { Exported, Result } from "./types";

const A = "#199e90";
const B = "#e0752d";

const CONF: Record<string, string> = {
  high: "bg-ok/15 text-ok",
  medium: "bg-warn/15 text-warn",
  low: "bg-raised text-fg",
  none: "bg-raised text-muted",
};

function MapButton({ hz }: { hz: 50 | 60 }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn btn-sm my-2" onClick={() => setOpen(true)}><Globe className="h-3.5 w-3.5" /> Where is it {hz} Hz?</button>
      {open && <MainsMap hz={hz} onClose={() => setOpen(false)} />}
    </>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="text-right tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[11.5px] tabular-nums">
        <thead>
          <tr className="text-left text-muted">{head.map((h) => <th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className="py-1 pr-2 align-top">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const db = (v: number | null, unit = "dBFS") => (v === null || v === undefined ? "not measurable" : `${v} ${unit}`);

function Body({ r, onSeek }: { r: Result; onSeek: (t: number) => void }) {
  const q = r.result;
  switch (r.kind) {
    case "statistics":
      return (
        <Rows
          rows={[
            ["Loudness", db(q.lufs, "LUFS")],
            ["RMS level", db(q.rms_db)],
            ["Peak", db(q.peak_db)],
            ["Crest factor", db(q.crest_db, "dB")],
            ["Noise floor", db(q.noise_floor_db)],
            ["DC offset", q.dc_offset],
            ["Clipped samples", q.clipped_samples.toLocaleString("en-US")],
            ["Sample rate", `${q.sample_rate.toLocaleString("en-US")} Hz`],
            ["Nyquist limit", fmtHz(q.nyquist_hz)],
          ]}
        />
      );
    case "harmonics":
      return q.found ? (
        <>
          <p className="mb-2">
            Fundamental <b>{q.f0.toFixed(2)} Hz</b> with {q.partials.length} partials.
          </p>
          <Table head={["#", "Frequency", "Level", "Off by"]} rows={q.partials.map((p: Record<string, number>) => [p.n, `${p.freq.toFixed(2)} Hz`, `${p.db.toFixed(1)} dB`, `${signed(p.off_hz)} Hz`])} />
        </>
      ) : (
        <p>No harmonic series was found.</p>
      );
    case "enf":
      return (
        <>
          <p className="mb-2">
            {q.found ? (
              <>
                Mains hum near <b>{q.mains} Hz</b>, mean {q.mean_hz?.toFixed(4)} Hz, valid {Math.round(q.share * 100)} % of the time.
              </>
            ) : (
              "No steady mains hum was found."
            )}
          </p>
          {q.found && <LineChart label="Mains frequency over time" x={q.trace.t} series={[{ name: "Recording", color: A, y: q.trace.f }]} fmtX={(t) => fmtTime(t, 1)} fmtY={(v) => v.toFixed(3)} minSpan={0.01} onPick={onSeek} />}
          {q.found && (q.mains === 50 || q.mains === 60) && <MapButton hz={q.mains} />}
          <Table head={["Harmonic", "Valid", "Median SNR"]} rows={q.harmonics.map((h: Record<string, number>) => [`${h.freq} Hz`, `${Math.round(h.share * 100)} %`, `${h.snr_db} dB`])} />
        </>
      );
    case "enf_compare":
      return (
        <>
          <p className="mb-2">
            Best match {q.match_utc ? <>when the recording starts at <b>{q.match_utc}</b> by the reference clock</> : <>when the recording starts <b>{Math.abs(q.offset_s)} s</b> {q.offset_s < 0 ? "before" : "after"} the start of the reference</>}.
          </p>
          <LineChart label="Recording and reference" x={q.trace.map((_: unknown, i: number) => i)} series={[{ name: "Recording", color: A, y: q.trace }, { name: "Reference", color: B, y: q.reference }]} fmtX={(t) => `${t} s`} fmtY={(v) => v.toFixed(3)} minSpan={0.01} />
          <Rows rows={[["RMS difference", `${q.rmse_hz} Hz`], ["Next best place", q.second_rmse_hz === null ? "none" : `${q.second_rmse_hz} Hz`], ["Correlation", q.correlation], ["Points compared", q.points]]} />
        </>
      );
    case "environment":
      return (
        <>
          <p className="mb-2">
            {q.rt60_s !== null ? (
              <>
                Room echo (RT60) about <b>{q.rt60_s} s</b>, from {q.decays} stops (middle half {q.rt60_low} to {q.rt60_high} s).
              </>
            ) : (
              `Too few clean stops to estimate the echo (${q.decays} found, 3 needed).`
            )}
          </p>
          <Table head={["Band", "Energy", "Mean", "Quietest 10 %"]} rows={q.bands.map((b: Record<string, number>) => [fmtHz(b.hz), `${(b.share * 100).toFixed(1)} %`, `${b.mean_db.toFixed(1)} dB`, `${b.floor_db.toFixed(1)} dB`])} />
        </>
      );
    case "resampling":
      return q.found ? (
        <p>
          The spectrum ends near <b>{fmtHz(q.cutoff_hz)}</b>, {q.drop_db} dB down, although the file could hold up to {fmtHz(q.nyquist_hz)}.
          {q.likely_rate && <> Likely upsampled from <b>{q.likely_rate / 1000} kHz</b>, or limited by a codec or filter.</>}
        </p>
      ) : (
        <p>No steep cut-off below {fmtHz(q.nyquist_hz)} (Nyquist limit) was found.</p>
      );
    case "edits":
      return (
        <>
          <p className="mb-2">
            {q.found ? `${plural(q.candidates.length, "place")} to listen to. ` : "No possible cuts were found. "}
            {q.phase_note}
          </p>
          {q.found && (
            <Table
              head={["Time", "Signs", "Confidence"]}
              rows={q.candidates.map((c: { t: number; confidence: string; signs: Record<string, number | string>[] }) => [
                <button key="t" className="text-accent hover:underline" onClick={() => onSeek(c.t)}>{fmtTime(c.t, 0.01)}</button>,
                c.signs.map((s) => (s.kind === "noise" ? `noise floor ${Number(s.change_db) > 0 ? "+" : ""}${s.change_db} dB` : `hum phase jump ${s.jump_deg}°`)).join(", "),
                c.confidence,
              ])}
            />
          )}
        </>
      );
    case "ai":
      return (
        <div className="space-y-2.5">
          {q.items.map((i: { name: string; value: number | null; unit: string; flag: boolean | null; rule: string; innocent: string }) => (
            <div key={i.name}>
              <div className="flex items-baseline gap-2">
                <span className="flex-1 font-medium">{i.name}</span>
                <span className="tabular-nums">{i.value === null ? "not found" : `${i.value} ${i.unit}`}</span>
                <span className={`chip ${i.flag ? "bg-warn/15 text-warn" : "bg-raised text-muted"}`}>{i.flag === null ? "no limit" : i.flag ? "flagged" : "not flagged"}</span>
              </div>
              <p className="text-xs text-muted">{i.rule} {i.innocent}</p>
            </div>
          ))}
        </div>
      );
    default:
      return null;
  }
}

interface CardProps {
  r: Result;
  evidenceId: number;
  shown: boolean;
  onShow: (() => void) | null;
  inReport: boolean;
  onReport: (v: boolean) => void;
  onSeek: (t: number) => void;
  onExported: (e: Exported) => void;
}

export function ResultCard({ r, evidenceId, shown, onShow, inReport, onReport, onSeek, onExported }: CardProps) {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const conf = r.result.confidence as string | undefined;
  const refresh = () => qc.invalidateQueries({ queryKey: ["audio-results", evidenceId] });
  const run = async (fn: () => Promise<unknown>, title: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(title, errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="panel p-3 text-[12.5px]" data-testid={`result-${r.kind}`}>
      <header className="mb-2 flex items-center gap-2">
        {r.kind === "ai" && <FlaskConical className="h-3.5 w-3.5 text-warn" />}
        <h3 className="flex-1 font-semibold">{r.title}</h3>
        {conf && <span className={`chip ${CONF[conf]}`}>{conf === "none" ? "no confidence" : `${conf} confidence`}</span>}
      </header>
      <Body r={r} onSeek={onSeek} />
      {(conf || r.result.caveats) && <p className="mt-2 text-xs text-muted">Indicator, not proof. {r.result.caveats?.[0]}</p>}
      <details className="mt-2 text-xs text-muted">
        <summary className="cursor-pointer hover:text-fg">Method and settings</summary>
        <p className="mt-1">{r.result.method}</p>
        {r.result.caveats?.slice(1).map((c: string) => <p key={c} className="mt-1">{c}</p>)}
        <p className="mt-1">
          Channel {r.channel}, {r.recipe.length ? `${plural(r.recipe.length, "edit")} applied` : "original sound"}, {Object.entries(r.settings).filter(([k]) => k !== "reference_sha256").map(([k, v]) => `${k} ${v}`).join(", ")}
        </p>
      </details>
      <footer className="mt-2 flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <label className="mr-auto flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" className="accent-[var(--color-accent)]" checked={inReport} onChange={(e) => onReport(e.target.checked)} /> In report
        </label>
        {r.kind === "enf" && r.result.found && (
          <>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => file.current?.click()} title="CSV with time (seconds or ISO date-time) and frequency">
              <Upload className="h-3.5 w-3.5" /> Compare with reference
            </button>
            <input
              ref={file}
              type="file"
              accept=".csv,.txt,.tsv"
              className="hidden"
              data-testid="enf-reference"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void run(async () => { await post(`/api/audio/${evidenceId}/enf-compare`, { result_id: r.id, name: f.name, csv: await f.text() }); await refresh(); }, "The reference could not be compared");
              }}
            />
          </>
        )}
        {onShow && (
          <button className="btn btn-ghost btn-sm" onClick={onShow} aria-pressed={shown} title={shown ? "Hide on the spectrogram" : "Show on the spectrogram"} aria-label={shown ? "Hide on the spectrogram" : "Show on the spectrogram"}>
            {shown ? <Eye className="h-3.5 w-3.5 text-accent" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>
        )}
        <PinButton kind="audio" id={r.id} small />
        <button className="btn btn-ghost btn-sm" disabled={busy} title="Export as CSV" aria-label="Export as CSV" onClick={() => run(async () => onExported(await post<Exported>(`/api/audio/${evidenceId}/export/result/${r.id}`)), "Export failed")}>
          <Download className="h-3.5 w-3.5" />
        </button>
        <button className="btn btn-ghost btn-sm" disabled={busy} title="Delete this result" aria-label="Delete this result" onClick={() => run(async () => { await api(`/api/audio/${evidenceId}/results/${r.id}`, { method: "DELETE" }); await refresh(); }, "Could not delete")}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </footer>
    </article>
  );
}
