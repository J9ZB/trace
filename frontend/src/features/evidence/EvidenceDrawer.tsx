import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, AudioWaveform, Box, Copy, Download, ExternalLink, FolderOpen, Loader2, MapPin, ScanEye, X } from "lucide-react";
import { LandmarkButton, CompareButton, Make3dButton, ReverseButton, SunButton, WideButton } from "./placeButtons";
import { FileMarks } from "@/features/where/FileMarks";
import { PinButton } from "@/features/pinned/PinButton";
import { SendToBoard } from "@/features/board/send";
import { get, patch, type EvidenceDetail, type ScreenMatch } from "@/lib/api";
import { useUi, toast } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { formatTime } from "@/lib/time";
import { errorMessage, formatBytes, formatDuration } from "@/lib/format";
import { ErrorState, Loading } from "@/components/ui";
import { JsonTree, KindChip, Thumb } from "@/components/evidence";
import { platformLabel } from "@/lib/accounts";
import type { DerivedRecord } from "@/features/viewer/types";
import { caseUrl } from "@/lib/caseSwitch";
import { reveal } from "@/lib/reveal";

/** What a browser window can show by itself. Anything else would leave an empty window behind. */
const SHOWN = /^(image\/(jpeg|png|gif|webp|bmp|avif)|video\/(mp4|webm)|audio\/|application\/(pdf|json)|text\/plain)/;

export function EvidenceDrawer() {
  const id = useUi((s) => s.openEvidence);
  const setId = useUi((s) => s.setOpenEvidence);
  return (
    <Dialog.Root open={id !== null} onOpenChange={(o) => !o && setId(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed top-0 right-0 z-50 flex h-full w-[min(760px,92vw)] flex-col border-l border-line-strong bg-panel shadow-2xl" aria-describedby={undefined} data-testid="evidence-drawer">
          {id !== null && <DrawerBody key={id} id={id} /> /* the key: a note being typed must not move to another item */}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DrawerBody({ id }: { id: number }) {
  const zone = useDisplayZone();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["evidence-detail", id], queryFn: () => get<EvidenceDetail>(`/api/evidence/${id}/detail`) });
  const [filter, setFilter] = useState("");
  const openViewer = useUi((s) => s.openViewer);
  const openModel = useUi((s) => s.openModel);
  const navigate = useNavigate();

  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState error={error ?? "Not found"} onRetry={() => refetch()} />;
  const { evidence: ev, metadata: md } = data;

  return (
    <>
      <div className="flex shrink-0 items-center gap-3 px-5 pt-4">
        <KindChip kind={ev.kind} />
        <Dialog.Title className="min-w-0 flex-1 truncate text-lg font-semibold" title={ev.original_name}>
          {ev.original_name}
        </Dialog.Title>
        <span className="text-xs text-faint">#{ev.id}</span>
        <Dialog.Close className="text-faint hover:text-fg" aria-label="Close">
          <X className="h-4 w-4" />
        </Dialog.Close>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 pt-3 pb-4">
        {(ev.kind === "image" || ev.kind === "video") && (
          <button className="btn btn-sm btn-primary" onClick={() => openViewer({ id: ev.id })} title="Zoom, filters, editing checks, frame stepping">
            <ScanEye className="h-3.5 w-3.5" /> Open in viewer
          </button>
        )}
        {ev.kind === "model3d" && <button className="btn btn-sm btn-primary" onClick={() => openModel(ev.id)}><Box className="h-3.5 w-3.5" /> Open in 3D</button>}
        {(ev.kind === "audio" || (ev.kind === "video" && !!md?.audio_channels)) && (
          <Dialog.Close asChild>
            <button className={`btn btn-sm ${ev.kind === "audio" ? "btn-primary" : ""}`} onClick={() => navigate(`/audio?id=${ev.id}`)} title="Spectrogram, mains hum, edit points, filters">
              <AudioWaveform className="h-3.5 w-3.5" /> Open in Audio Lab
            </button>
          </Dialog.Close>
        )}
        <PinButton kind="evidence" id={ev.id} />
        <SendToBoard type={ev.kind === "model3d" ? "model" : "media"} refId={ev.id} />
        {(ev.kind === "image" || ev.kind === "video") && <><LandmarkButton id={ev.id} frame={null} /><ReverseButton id={ev.id} frame={ev.kind === "video" ? 0 : null} /><SunButton id={ev.id} frame={ev.kind === "video" ? 0 : null} /><WideButton id={ev.id} /></>}
        {ev.kind === "image" && <><CompareButton id={ev.id} frame={null} /><Make3dButton id={ev.id} frame={null} /></>}
        {SHOWN.test(ev.mime) && (
          <a className="btn btn-sm" href={caseUrl(`/api/evidence/${ev.id}/file`)} target="_blank" rel="noreferrer" title="Open the stored original in a new window">
            <ExternalLink className="h-3.5 w-3.5" /> Open
          </a>
        )}
        <button className="btn btn-sm" title="Show the stored original in Windows Explorer" onClick={() => reveal({ evidence_id: ev.id })}>
          <FolderOpen className="h-3.5 w-3.5" /> Show in folder
        </button>
        <a className="btn btn-sm" href={`/api/evidence/${ev.id}/file?download=true`} download>
          <Download className="h-3.5 w-3.5" /> Save copy
        </a>
      </div>

      <Tabs.Root defaultValue="overview" className="flex min-h-0 flex-1 flex-col">
        <Tabs.List className="flex shrink-0 gap-1 border-b border-line px-5">
          {[
            ["overview", "Overview"],
            ["exif", "ExifTool"],
            ["ffprobe", "ffprobe"],
            ["hashes", "Hashes"],
            ["history", `History (${data.audit.length})`],
          ].map(([v, l]) => (
            <Tabs.Trigger key={v} value={v} className="-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] text-muted data-[state=active]:border-accent data-[state=active]:text-accent">
              {l}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <Tabs.Content value="overview" className="space-y-5">
            <Preview id={ev.id} kind={ev.kind} mime={ev.mime} hasThumb={data.has_thumb} />
            {md?.errors && md.errors.length > 0 && (
              <div className="flex gap-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-xs text-warn">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <div>{md.errors.map((e, i) => <div key={i}>{e}</div>)}</div>
              </div>
            )}
            {!md && <div className="rounded-md border border-line bg-panel-2 p-3 text-xs text-muted">Not analysed yet. Run “Analyse now” on the Analysis screen.</div>}
            <Facts
              rows={[
                ["Captured", md?.capture_time_utc ? <span className={md.capture_time_weak ? "text-warn" : ""}>{formatTime(md.capture_time_utc, zone)}</span> : "—"],
                ["Time source", md?.capture_time_source ? <span className={md.capture_time_weak ? "text-warn" : "text-muted"}>{md.capture_time_source}{md.tz_offset ? ` · offset ${md.tz_offset}` : ""}</span> : "—"],
                ["Location", md?.gps_lat != null ? (
                  <span className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-accent" />
                    <span className="mono">{md.gps_lat.toFixed(6)}, {md.gps_lon!.toFixed(6)}</span>
                    {md.gps_alt != null && <span className="text-faint">· {md.gps_alt.toFixed(1)} m</span>}
                    <span className="text-faint">· {md.gps_source}</span>
                  </span>
                ) : "None in file"],
                ["Camera", [md?.make, md?.model].filter(Boolean).join(" ") || "—"],
                ["Software", md?.software ?? "—"],
                ["Dimensions", md?.width ? `${md.width} × ${md.height}${md.rotation ? ` · rotated ${md.rotation}°` : ""}` : "—"],
                ...(data.screen ? ([["Screenshot from", <Screen key="screen" s={data.screen} />]] as [string, React.ReactNode][]) : []),
                ...(ev.kind === "video" || ev.kind === "audio"
                  ? ([
                      ["Duration", md?.duration != null ? formatDuration(md.duration, true) : "—"],
                      ["Streams", [md?.codec && `${md.codec}${md.fps ? ` @ ${md.fps} fps` : ""}`, md?.audio_codec && `${md.audio_codec} ${md.audio_channels ?? ""}ch ${md.sample_rate ? `${md.sample_rate} Hz` : ""}`].filter(Boolean).join(" · ") || "—"],
                      ["Container", [md?.container, md?.encoder].filter(Boolean).join(" · ") || "—"],
                      ["Keyframes", md?.keyframes ?? "—"],
                    ] as [string, React.ReactNode][])
                  : []),
                ...(ev.kind === "image"
                  ? ([
                      ["Format", [md?.codec, md?.jpeg_quality != null && `JPEG quality ≈ ${md.jpeg_quality} (estimated from quantisation tables)`].filter(Boolean).join(" · ") || "—"],
                      ["Metadata", md?.has_exif == null ? "—" : md.has_exif ? "EXIF/XMP present" : md.metadata_stripped ? <span className="text-warn">None — consistent with platform re-encode or removal (indicator)</span> : "None"],
                      ["EXIF thumbnail", md?.thumb_mismatch == null ? "None embedded" : md.thumb_mismatch ? <span className="text-warn">Differs from main image — pHash distance {md.thumb_distance} bits (indicator)</span> : `Matches main image (distance ${md.thumb_distance} bits)`],
                    ] as [string, React.ReactNode][])
                  : []),
                ["Duplicates", data.duplicate_groups.length ? data.duplicate_groups.map((g) => <DupLink key={g.group_id} g={g} />) : "None found"],
              ]}
            />
            {(ev.kind === "image" || ev.kind === "video") && <FileMarks id={ev.id} />}
            <Provenance data={data} />
            {(ev.kind === "image" || ev.kind === "video") && <DerivedFiles id={ev.id} />}
            <Facts
              title="Evidence record"
              rows={[
                ["SHA-256", <HashLine key="s" v={ev.sha256} />],
                ["MD5", <HashLine key="m" v={ev.md5} />],
                ["Size", `${formatBytes(ev.size)} (${ev.size.toLocaleString("en-US")} bytes)`],
                ["Type", `${ev.mime} (detected from content)`],
                ["Imported", formatTime(ev.imported_at, zone)],
                ["Source", <span key="src" className="mono break-all text-muted">{ev.original_path || ev.original_name}</span>],
                ["Source modified", ev.source_mtime ? formatTime(ev.source_mtime, zone) : "Unknown"],
                ["Stored as", <span key="st" className="mono break-all text-muted">{ev.stored_path}</span>],
              ]}
            />
            <Notes id={ev.id} notes={ev.notes} />
          </Tabs.Content>

          <Tabs.Content value="exif">
            {md?.exiftool ? (
              <>
                <input className="input mb-3" placeholder="Filter tags…" value={filter} onChange={(e) => setFilter(e.target.value)} />
                <JsonTree data={md.exiftool} filter={filter} />
              </>
            ) : (
              <div className="text-sm text-muted">No ExifTool output for this item.</div>
            )}
          </Tabs.Content>

          <Tabs.Content value="ffprobe">
            {md?.ffprobe ? <JsonTree data={md.ffprobe} /> : <div className="text-sm text-muted">ffprobe is only run for video and audio.</div>}
          </Tabs.Content>

          <Tabs.Content value="hashes" className="space-y-4">
            <Facts rows={[["SHA-256", <HashLine key="s" v={ev.sha256} />], ["MD5", <HashLine key="m" v={ev.md5} />], ["Decoded pixels SHA-256", md?.pixel_sha256 ? <HashLine key="p" v={md.pixel_sha256} /> : "—"]]} />
            {data.hashes.length > 0 && (
              <div className="overflow-hidden rounded-md border border-line">
                <table className="w-full text-xs">
                  <thead className="bg-panel-2 text-xs text-faint">
                    <tr><th className="px-3 py-1.5 text-left font-medium">Frame</th><th className="px-3 py-1.5 text-left font-medium">Time</th><th className="px-3 py-1.5 text-left font-medium">pHash</th><th className="px-3 py-1.5 text-left font-medium">dHash</th><th className="px-3 py-1.5 text-left font-medium">aHash</th></tr>
                  </thead>
                  <tbody className="mono">
                    {data.hashes.map((h) => (
                      <tr key={h.frame_index} className="border-t border-line">
                        <td className="px-3 py-1">{h.frame_index}</td>
                        <td className="px-3 py-1 text-muted">{h.frame_ms != null ? formatDuration(h.frame_ms / 1000, true) : "—"}</td>
                        <td className="px-3 py-1">{h.phash}</td>
                        <td className="px-3 py-1 text-muted">{h.dhash}</td>
                        <td className="px-3 py-1 text-muted">{h.ahash}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {md?.jpeg_qtables && (
              <div>
                <div className="label">JPEG quantisation tables</div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {Object.entries(md.jpeg_qtables).map(([k, t]) => (
                    <div key={k} className="rounded-md border border-line p-2">
                      <div className="mb-1 text-xs text-faint">Table {k} {k === "0" ? "(luminance)" : "(chrominance)"}</div>
                      <div className="mono grid grid-cols-8 gap-x-2 text-xs">{t.map((v, i) => <span key={i} className="text-right">{v}</span>)}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Tabs.Content>

          <Tabs.Content value="history">
            <ul className="space-y-2">
              {data.audit.map((a) => (
                <li key={a.id} className="rounded-md border border-line p-3 text-xs">
                  <div className="flex gap-3">
                    <span className="mono text-accent">{a.action}</span>
                    <span className="flex-1 text-muted">{a.actor}</span>
                    <span className="mono text-faint">{formatTime(a.ts_utc, zone)}</span>
                  </div>
                  <pre className="mono mt-2 overflow-x-auto whitespace-pre-wrap break-all text-faint">{JSON.stringify(a.details, null, 2)}</pre>
                </li>
              ))}
            </ul>
          </Tabs.Content>
        </div>
      </Tabs.Root>
    </>
  );
}

function Preview({ id, kind, mime, hasThumb }: { id: number; kind: string; mime: string; hasThumb: boolean }) {
  const src = caseUrl(`/api/evidence/${id}/file`);
  if (kind === "image" && /^image\/(jpeg|png|gif|webp|bmp|svg\+xml|avif)$/.test(mime))
    return <img src={src} alt="" className="max-h-[360px] w-full rounded-md border border-line bg-bg object-contain" />;
  if (kind === "video") return <video src={src} controls preload="metadata" className="max-h-[360px] w-full rounded-md border border-line bg-black" />;
  if (kind === "audio") return <audio src={src} controls preload="metadata" className="w-full" />;
  return <Thumb id={id} kind={kind} hasThumb={hasThumb} fit="contain" className="h-48 w-full rounded-md border border-line" />;
}

function Facts({ title, rows }: { title?: string; rows: [string, React.ReactNode][] }) {
  return (
    <div>
      {title && <div className="label">{title}</div>}
      <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function HashLine({ v }: { v: string }) {
  return (
    <button
      className="mono flex max-w-full items-center gap-1.5 text-left break-all hover:text-accent"
      onClick={() => {
        void navigator.clipboard.writeText(v);
        toast.info("Copied", v);
      }}
      title="Copy"
    >
      {v} <Copy className="h-3 w-3 shrink-0 text-faint" />
    </button>
  );
}

const METHOD_LABEL: Record<string, string> = { pixels: "identical pixels", phash: "perceptual hash", video_keyframes: "video keyframes" };

function DupLink({ g }: { g: EvidenceDetail["duplicate_groups"][number] }) {
  const setOpen = useUi((s) => s.setOpenEvidence);
  return (
    <div className="text-xs">
      <span className="chip bg-warn/15 text-warn">{METHOD_LABEL[g.method] ?? g.method}</span>{" "}
      with{" "}
      {g.others.map((o, i) => (
        <span key={o}>
          {i > 0 && ", "}
          <button className="text-accent hover:underline" onClick={() => setOpen(o)}>#{o}</button>
        </span>
      ))}
    </div>
  );
}

function Notes({ id, notes }: { id: number; notes: string }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(notes);
  useEffect(() => setValue(notes), [notes]);
  const save = useMutation({
    mutationFn: () => patch(`/api/evidence/${id}`, { notes: value }),
    onSuccess: () => {
      toast.success("Note saved");
      void qc.invalidateQueries({ queryKey: ["evidence-detail", id] });
    },
    onError: (e) => toast.error("Could not save note", errorMessage(e)),
  });
  return (
    <div>
      <div className="label">Your notes (changes are logged)</div>
      <textarea className="input h-auto min-h-[70px] py-2" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <button className="btn btn-sm" disabled={value === notes || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save note
        </button>
      </div>
    </div>
  );
}

const CAPTURE_ROLE: Record<string, string> = { png: "full-page screenshot", html: "rendered HTML", mhtml: "MHTML archive", json: "capture record (headers, redirects)", media: "media downloaded with yt-dlp" };

/** Subject account, posts this file belongs to (with what the platform export recorded) and the capture that produced it. */
function Provenance({ data }: { data: EvidenceDetail }) {
  const zone = useDisplayZone();
  const openPost = useUi((s) => s.setOpenPost);
  const { account, posts, capture } = data;
  if (!account && !posts.length && !capture) return null;
  return (
    <div data-testid="evidence-provenance">
      <div className="label">Where it came from</div>
      <div className="space-y-2 text-[13px]">
        {account && (
          <div className="flex gap-3"><span className="w-[140px] shrink-0 text-muted">Account</span><span>{platformLabel(account.platform)} · @{account.handle}{account.display_name ? ` (${account.display_name})` : ""}</span></div>
        )}
        {capture && (
          <div className="flex gap-3">
            <span className="w-[140px] shrink-0 text-muted">Page capture</span>
            <span className="min-w-0">
              {CAPTURE_ROLE[capture.role] ?? capture.role} of <span className="mono break-all text-xs">{capture.final_url || capture.url}</span>
              <span className="block text-xs text-faint">captured {formatTime(capture.captured_at, zone)}{capture.http_status != null ? ` · HTTP ${capture.http_status}` : ""} · capture #{capture.id}</span>
            </span>
          </div>
        )}
        {posts.map((p) => {
          const m = p.export_media;
          const recorded = [
            m.taken_at_utc && `taken ${formatTime(m.taken_at_utc, zone)}`,
            m.uploaded_at_utc && `uploaded ${formatTime(m.uploaded_at_utc, zone)}`,
            m.upload_ip && `upload IP ${m.upload_ip}`,
            m.camera,
            m.lat != null && `${m.lat.toFixed(5)}, ${m.lon?.toFixed(5)}`,
          ].filter(Boolean);
          return (
            <div key={p.post_id} className="rounded-md border border-line p-3" data-testid="evidence-post-link">
              <button className="block w-full text-left" onClick={() => openPost(p.post_id)}>
                <div className="flex items-center gap-2 text-xs">
                  <span className="chip bg-accent/12 text-accent">{platformLabel(p.platform)}</span>
                  <span className="font-medium">Post #{p.post_id}</span>
                  <span className="flex-1" />
                  <span className="mono text-muted">{p.posted_at_utc ? formatTime(p.posted_at_utc, zone, { seconds: false }) : "no posted time"}</span>
                </div>
                <p className={`mt-1.5 line-clamp-2 text-[13px] ${p.text ? "" : "text-faint italic"}`} dir="auto">{p.text || p.title || "No text"}</p>
              </button>
              {recorded.length > 0 && (
                <div className="mt-2 border-t border-line pt-2 text-xs">
                  <span className="text-muted">Recorded by the platform export: </span>
                  <span className="mono">{recorded.join(" · ")}</span>
                </div>
              )}
              <div className="mt-1 mono truncate text-xs text-faint" title={m.uri}>{m.uri}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Versions and frames made from this item in the viewer (Phase 4). */
function DerivedFiles({ id }: { id: number }) {
  const zone = useDisplayZone();
  const openViewer = useUi((s) => s.openViewer);
  const { data, isPending, isError, refetch } = useQuery({ queryKey: ["derived", id], queryFn: () => get<DerivedRecord[]>(`/api/viewer/${id}/derived`) });
  if (isPending) return <div className="text-xs text-muted">Loading saved versions…</div>;
  if (isError && !data)
    return (
      <div className="flex items-center gap-2 text-xs text-muted" role="alert">
        Could not load the versions saved in the viewer.
        <button className="btn btn-sm" onClick={() => void refetch()}>Try again</button>
      </div>
    );
  if (!data.length) return null;
  return (
    <div data-testid="derived-files">
      <div className="label">Made in the viewer ({data.length})</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
        {data.map((d) => (
          <button
            key={d.id}
            className="overflow-hidden rounded-md border border-line bg-panel-2 text-left text-xs hover:border-accent/60"
            onClick={() => openViewer({ id, recipe: d.recipe, frame: d.frame_index })}
            title={d.recipe.length ? "Open in the viewer with this recipe" : "Open this frame in the viewer"}
          >
            <img src={caseUrl(`/api/viewer/derived/${d.id}/thumb?max_side=200`)} alt="" className="h-24 w-full bg-bg object-contain" />
            <div className="p-1.5">
              <div className="truncate font-medium" title={d.label}>{d.label}</div>
              <div className="text-faint">#{d.id} · {d.kind === "frame" ? "frame" : "version"} · {formatTime(d.created_at, zone, { seconds: false })}</div>
              <div className="mono truncate text-[11px] text-faint" title={d.sha256}>{d.sha256.slice(0, 16)}…</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Phones and tablets whose screen has exactly this many pixels. */
function Screen({ s }: { s: ScreenMatch }) {
  return (
    <div className="space-y-1.5" data-testid="screen-match">
      {s.groups.map((g) => (
        <div key={g.maker + g.zoomed}><strong className="font-semibold">{g.maker}</strong> {g.names.join(", ")}{g.zoomed && <span className="text-muted"> (with the zoomed display)</span>}{g.unsure.length > 0 && <span className="text-muted">, maybe {g.unsure.join(", ")}</span>}</div>
      ))}
      <div className="text-xs leading-relaxed text-muted"><span className={s.confidence === "low" ? "text-warn" : ""}>Indicator, {s.confidence} confidence.</span> {s.why.join(" ")} {s.method}</div>
    </div>
  );
}
