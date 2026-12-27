import { useRef, useState, type ReactNode } from "react";
import { Download, Earth, Eye, EyeOff, FlaskConical, Globe, Trash2, Upload } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { PinButton } from "@/features/pinned/PinButton";
import { addClue } from "@/features/where/store";
import { api, post } from "@/lib/api";
import { toast } from "@/lib/stores";
import { errorMessage, plural } from "@/lib/format";
import { LineChart } from "./LineChart";
import { MainsMap } from "./MainsMap";
import { signed, fmtHz, fmtTime } from "./scale";
import type { Exported, Result } from "./types";
import { tr, tx } from "@/lib/i18n";
import { autoName } from "@/lib/serverText";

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
  const navigate = useNavigate();
  const toFinder = () => {
    addClue({ kind: "hz", value: String(hz), label: tr("{0} Hz", hz) });
    navigate("/where?q=country");
  };
  return (
    <>
      <button className="btn btn-sm my-2" onClick={() => setOpen(true)}><Globe className="h-3.5 w-3.5" />{tx(" Where is it {0} Hz?", hz)}</button>
      <button className="btn btn-sm my-2 ms-1.5" onClick={toFinder} data-testid="hz-clue"><Earth className="h-3.5 w-3.5" />{tr(" Use in the country finder")}</button>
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
          <dd className="text-end tabular-nums">{v}</dd>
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
          <tr className="text-start text-muted">{head.map((h) => <th key={h} className="py-1 pe-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className="py-1 pe-2 align-top">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const db = (v: number | null, unit = "dBFS") => (v === null || v === undefined ? tr("not measurable") : `${v} ${unit}`);

function Body({ r, onSeek }: { r: Result; onSeek: (t: number) => void }) {
  const q = r.result;
  switch (r.kind) {
    case "statistics":
      return (
        <Rows
          rows={[
            [tr("Loudness"), db(q.lufs, tr("LUFS"))],
            [tr("RMS level"), db(q.rms_db)],
            [tr("Peak"), db(q.peak_db)],
            [tr("Crest factor"), db(q.crest_db, "dB")],
            [tr("Noise floor"), db(q.noise_floor_db)],
            [tr("DC offset"), q.dc_offset],
            [tr("Clipped samples"), q.clipped_samples.toLocaleString("en-US")],
            [tr("Sample rate"), tr("{0} Hz", q.sample_rate.toLocaleString("en-US"))],
            [tr("Nyquist limit"), fmtHz(q.nyquist_hz)],
          ]}
        />
      );
    case "harmonics":
      return q.found ? (
        <>
          <p className="mb-2">
            {tx("Fundamental {0} with {1} partials.", <b>{tx("{0} Hz", q.f0.toFixed(2))}</b>, q.partials.length)}
          </p>
          <Table head={["#", tr("Frequency"), tr("Level"), tr("Off by")]} rows={q.partials.map((p: Record<string, number>) => [p.n, tr("{0} Hz", p.freq.toFixed(2)), `${p.db.toFixed(1)} dB`, tr("{0} Hz", signed(p.off_hz))])} />
        </>
      ) : (
        <p>{tr("No harmonic series was found.")}</p>
      );
    case "enf":
      return (
        <>
          <p className="mb-2">
            {q.found ? (
              <>
                {tx("Mains hum near {0}, mean {1} Hz, valid {2} % of the time.", <b>{tx("{0} Hz", q.mains)}</b>, q.mean_hz?.toFixed(4), Math.round(q.share * 100))}
              </>
            ) : (
              tr("No steady mains hum was found.")
            )}
          </p>
          {q.found && <LineChart label={tr("Mains frequency over time")} x={q.trace.t} series={[{ name: tr("Recording"), color: A, y: q.trace.f }]} fmtX={(t) => fmtTime(t, 1)} fmtY={(v) => v.toFixed(3)} minSpan={0.01} onPick={onSeek} />}
          {q.found && (q.mains === 50 || q.mains === 60) && <MapButton hz={q.mains} />}
          <Table head={[tr("Harmonic"), tr("Valid"), tr("Median SNR")]} rows={q.harmonics.map((h: Record<string, number>) => [tr("{0} Hz", h.freq), `${Math.round(h.share * 100)} %`, `${h.snr_db} dB`])} />
        </>
      );
    case "enf_compare":
      return (
        <>
          <p className="mb-2">
            {tr("Best match ")}{q.match_utc ? <>{tx("when the recording starts at {0} by the reference clock", <b>{q.match_utc}</b>)}</> : <>{tx("when the recording starts {0} {1} the start of the reference", <b>{Math.abs(q.offset_s)} s</b>, q.offset_s < 0 ? tr("before") : tr("after"))}</>}.
          </p>
          <LineChart label={tr("Recording and reference")} x={q.trace.map((_: unknown, i: number) => i)} series={[{ name: tr("Recording"), color: A, y: q.trace }, { name: tr("Reference"), color: B, y: q.reference }]} fmtX={(t) => `${t} s`} fmtY={(v) => v.toFixed(3)} minSpan={0.01} />
          <Rows rows={[[tr("RMS difference"), tr("{0} Hz", q.rmse_hz)], [tr("Next best place"), q.second_rmse_hz === null ? "none" : tr("{0} Hz", q.second_rmse_hz)], [tr("Correlation"), q.correlation], [tr("Points compared"), q.points]]} />
        </>
      );
    case "environment":
      return (
        <>
          <p className="mb-2">
            {q.rt60_s !== null ? (
              <>
                {tx("Room echo (RT60) about {0}, from {1} stops (middle half {2} to {3} s).", <b>{q.rt60_s} s</b>, q.decays, q.rt60_low, q.rt60_high)}
              </>
            ) : (
              tr("Too few clean stops to estimate the echo ({0} found, 3 needed).", q.decays)
            )}
          </p>
          <Table head={[tr("Band"), tr("Energy"), tr("Mean"), tr("Quietest 10 %")]} rows={q.bands.map((b: Record<string, number>) => [fmtHz(b.hz), `${(b.share * 100).toFixed(1)} %`, `${b.mean_db.toFixed(1)} dB`, `${b.floor_db.toFixed(1)} dB`])} />
        </>
      );
    case "resampling":
      return q.found ? (
        <p>
          {tx("The spectrum ends near {0}, {1} dB down, although the file could hold up to {2}.", <b>{fmtHz(q.cutoff_hz)}</b>, q.drop_db, fmtHz(q.nyquist_hz))}
          {q.likely_rate && <>{tx(" Likely upsampled from {0}, or limited by a codec or filter.", <b>{tx("{0} kHz", q.likely_rate / 1000)}</b>)}</>}
        </p>
      ) : (
        <p>{tx("No steep cut-off below {0} (Nyquist limit) was found.", fmtHz(q.nyquist_hz))}</p>
      );
    case "edits":
      return (
        <>
          <p className="mb-2">
            {q.found ? tr("{0} to listen to. ", plural(q.candidates.length, "place")) : tr("No possible cuts were found. ")}
            {q.phase_note}
          </p>
          {q.found && (
            <Table
              head={[tr("Time"), tr("Signs"), tr("Confidence")]}
              rows={q.candidates.map((c: { t: number; confidence: string; signs: Record<string, number | string>[] }) => [
                <button key="t" className="text-accent hover:underline" onClick={() => onSeek(c.t)}>{fmtTime(c.t, 0.01)}</button>,
                c.signs.map((s) => (s.kind === "noise" ? tr("noise floor {0}{1} dB", Number(s.change_db) > 0 ? "+" : "", s.change_db) : tr("hum phase jump {0}°", s.jump_deg))).join(", "),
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
                <span className="tabular-nums">{i.value === null ? tr("not found") : `${i.value} ${i.unit}`}</span>
                <span className={`chip ${i.flag ? "bg-warn/15 text-warn" : "bg-raised text-muted"}`}>{i.flag === null ? tr("no limit") : i.flag ? tr("flagged") : tr("not flagged")}</span>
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
        <h3 className="flex-1 font-semibold">{autoName(r.title)}</h3>
        {conf && <span className={`chip ${CONF[conf]}`}>{conf === "none" ? tr("no confidence") : tr("{0} confidence", conf)}</span>}
      </header>
      <Body r={r} onSeek={onSeek} />
      {(conf || r.result.caveats) && <p className="mt-2 text-xs text-muted">{tx("Indicator, not proof. {0}", r.result.caveats?.[0])}</p>}
      <details className="mt-2 text-xs text-muted">
        <summary className="cursor-pointer hover:text-fg">{tr("Method and settings")}</summary>
        <p className="mt-1">{r.result.method}</p>
        {r.result.caveats?.slice(1).map((c: string) => <p key={c} className="mt-1">{c}</p>)}
        <p className="mt-1">
          {tx("Channel {0}, {1}, {2}", r.channel, r.recipe.length ? tr("{0} applied", plural(r.recipe.length, "edit")) : tr("original sound"), Object.entries(r.settings).filter(([k]) => k !== "reference_sha256").map(([k, v]) => `${k} ${v}`).join(", "))}
        </p>
      </details>
      <footer className="mt-2 flex flex-wrap items-center gap-1 border-t border-line pt-2">
        <label className="me-auto flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" className="accent-[var(--color-accent)]" checked={inReport} onChange={(e) => onReport(e.target.checked)} />{tr(" In report")}
        </label>
        {r.kind === "enf" && r.result.found && (
          <>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => file.current?.click()} title={tr("CSV with time (seconds or ISO date-time) and frequency")}>
              <Upload className="h-3.5 w-3.5" />{tr(" Compare with reference")}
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
                if (f) void run(async () => { await post(`/api/audio/${evidenceId}/enf-compare`, { result_id: r.id, name: f.name, csv: await f.text() }); await refresh(); }, tr("The reference could not be compared"));
              }}
            />
          </>
        )}
        {onShow && (
          <button className="btn btn-ghost btn-sm" onClick={onShow} aria-pressed={shown} title={shown ? tr("Hide on the spectrogram") : tr("Show on the spectrogram")} aria-label={shown ? tr("Hide on the spectrogram") : tr("Show on the spectrogram")}>
            {shown ? <Eye className="h-3.5 w-3.5 text-accent" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>
        )}
        <PinButton kind="audio" id={r.id} small />
        <button className="btn btn-ghost btn-sm" disabled={busy} title={tr("Export as CSV")} aria-label={tr("Export as CSV")} onClick={() => run(async () => onExported(await post<Exported>(`/api/audio/${evidenceId}/export/result/${r.id}`)), tr("Export failed"))}>
          <Download className="h-3.5 w-3.5" />
        </button>
        <button className="btn btn-ghost btn-sm" disabled={busy} title={tr("Delete this result")} aria-label={tr("Delete this result")} onClick={() => run(async () => { await api(`/api/audio/${evidenceId}/results/${r.id}`, { method: "DELETE" }); await refresh(); }, tr("Could not delete"))}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </footer>
    </article>
  );
}
