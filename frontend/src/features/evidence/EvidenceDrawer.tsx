import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, AudioWaveform, Box, Copy, Download, ExternalLink, FolderOpen, Loader2, MapPin, ScanEye, X } from "lucide-react";
import { CodesButton, LandmarkButton, CompareButton, Make3dButton, ReverseButton, SunButton, WideButton } from "./placeButtons";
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
import { isolate, tr, tx } from "@/lib/i18n";
import { autoName, serverText } from "@/lib/serverText";

/** What a browser window can show by itself. Anything else would leave an empty window behind. */
const SHOWN = /^(image\/(jpeg|png|gif|webp|bmp|avif)|video\/(mp4|webm)|audio\/|application\/(pdf|json)|text\/plain)/;

export function EvidenceDrawer() {
  const id = useUi((s) => s.openEvidence);
  const setId = useUi((s) => s.setOpenEvidence);
  return (
    <Dialog.Root open={id !== null} onOpenChange={(o) => !o && setId(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed top-0 end-0 z-50 flex h-full w-[min(760px,92vw)] flex-col border-s border-line-strong bg-panel shadow-2xl" aria-describedby={undefined} data-testid="evidence-drawer">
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
  if (error || !data) return <ErrorState error={error ?? tr("Not found")} onRetry={() => refetch()} />;
  const { evidence: ev, metadata: md } = data;

  return (
    <>
      <div className="flex shrink-0 items-center gap-3 px-5 pt-4">
        <KindChip kind={ev.kind} />
        <Dialog.Title className="min-w-0 flex-1 truncate text-lg font-semibold" title={ev.original_name}>
          {ev.original_name}
        </Dialog.Title>
        <span className="text-xs text-faint">#{ev.id}</span>
        <Dialog.Close className="text-faint hover:text-fg" aria-label={tr("Close")}>
          <X className="h-4 w-4" />
        </Dialog.Close>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-5 pt-3 pb-4">
        {(ev.kind === "image" || ev.kind === "video") && (
          <button className="btn btn-sm btn-primary" onClick={() => openViewer({ id: ev.id })} title={tr("Zoom, filters, editing checks, frame stepping")}>
            <ScanEye className="h-3.5 w-3.5" />{tr(" Open in viewer")}
          </button>
        )}
        {ev.kind === "model3d" && <button className="btn btn-sm btn-primary" onClick={() => openModel(ev.id)}><Box className="h-3.5 w-3.5" />{tr(" Open in 3D")}</button>}
        {(ev.kind === "audio" || (ev.kind === "video" && !!md?.audio_channels)) && (
          <Dialog.Close asChild>
            <button className={`btn btn-sm ${ev.kind === "audio" ? "btn-primary" : ""}`} onClick={() => navigate(`/audio?id=${ev.id}`)} title={tr("Spectrogram, mains hum, edit points, filters")}>
              <AudioWaveform className="h-3.5 w-3.5" />{tr(" Open in Audio")}
            </button>
          </Dialog.Close>
        )}
        <PinButton kind="evidence" id={ev.id} />
        <SendToBoard type={ev.kind === "model3d" ? "model" : "media"} refId={ev.id} />
        {(ev.kind === "image" || ev.kind === "video") && <><LandmarkButton id={ev.id} frame={null} /><ReverseButton id={ev.id} frame={ev.kind === "video" ? 0 : null} /><CodesButton id={ev.id} frame={ev.kind === "video" ? 0 : null} /><SunButton id={ev.id} frame={ev.kind === "video" ? 0 : null} /><WideButton id={ev.id} /></>}
        {ev.kind === "image" && <><CompareButton id={ev.id} frame={null} /><Make3dButton id={ev.id} frame={null} /></>}
        {SHOWN.test(ev.mime) && (
          <a className="btn btn-sm" href={caseUrl(`/api/evidence/${ev.id}/file`)} target="_blank" rel="noreferrer" title={tr("Open the stored original in a new window")}>
            <ExternalLink className="h-3.5 w-3.5" />{tr(" Open")}
          </a>
        )}
        <button className="btn btn-sm" title={tr("Show the stored original in Windows Explorer")} onClick={() => reveal({ evidence_id: ev.id })}>
          <FolderOpen className="h-3.5 w-3.5" />{tr(" Show in folder")}
        </button>
        <a className="btn btn-sm" href={`/api/evidence/${ev.id}/file?download=true`} download>
          <Download className="h-3.5 w-3.5" />{tr(" Save copy")}
        </a>
      </div>

      <Tabs.Root defaultValue="overview" className="flex min-h-0 flex-1 flex-col">
        <Tabs.List className="flex shrink-0 gap-1 border-b border-line px-5">
          {[
            ["overview", tr("Overview")],
            ["exif", tr("All metadata")],
            [tr("Video and sound"), tr("Video and sound")],
            ["hashes", tr("Hashes")],
            ["history", tr("History ({0})", data.audit.length)],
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
            {!md && <div className="rounded-md border border-line bg-panel-2 p-3 text-xs text-muted">{tr("Not analysed yet. Press “Analyse now” on the Metadata screen.")}</div>}
            <Facts
              rows={[
                [tr("Taken"), md?.capture_time_utc ? <span className={md.capture_time_weak ? "text-warn" : ""}>{formatTime(md.capture_time_utc, zone)}</span> : "—"],
                [tr("Time source"), md?.capture_time_source ? <span className={md.capture_time_weak ? "text-warn" : "text-muted"}>{serverText(md.capture_time_source)}{md.tz_offset ? tr(" · offset {0}", md.tz_offset) : ""}</span> : "—"],
                [tr("Location"), md?.gps_lat != null ? (
                  <span className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-accent" />
                    <span className="mono">{md.gps_lat.toFixed(6)}, {md.gps_lon!.toFixed(6)}</span>
                    {md.gps_alt != null && <span className="text-faint">· {md.gps_alt.toFixed(1)} m</span>}
                    <span className="text-faint">· {md.gps_source}</span>
                  </span>
                ) : tr("None in file")],
                [tr("Camera"), [md?.make, md?.model].filter(Boolean).join(" ") || "—"],
                [tr("Software"), md?.software ?? "—"],
                [tr("Dimensions"), md?.width ? `${isolate(`${md.width} × ${md.height}`)}${md.rotation ? tr(" · rotated {0}°", md.rotation) : ""}` : "—"],
                ...(data.screen ? ([[tr("Screenshot from"), <Screen key="screen" s={data.screen} />]] as [string, React.ReactNode][]) : []),
                ...(ev.kind === "video" || ev.kind === "audio"
                  ? ([
                      [tr("Duration"), md?.duration != null ? formatDuration(md.duration, true) : "—"],
                      [tr("Streams"), [md?.codec && isolate(`${md.codec}${md.fps ? ` @ ${md.fps} fps` : ""}`), md?.audio_codec && isolate(`${md.audio_codec} ${md.audio_channels ?? ""}ch ${md.sample_rate ? `${md.sample_rate} Hz` : ""}`)].filter(Boolean).join(" · ") || "—"],
                      [tr("Container"), [md?.container, md?.encoder].filter(Boolean).join(" · ") || "—"],
                      [tr("Keyframes"), md?.keyframes ?? "—"],
                    ] as [string, React.ReactNode][])
                  : []),
                ...(ev.kind === "image"
                  ? ([
                      [tr("Format"), [md?.codec, md?.jpeg_quality != null && tr("JPEG quality ≈ {0} (estimated)", md.jpeg_quality)].filter(Boolean).join(" · ") || "—"],
                      [tr("Metadata"), md?.has_exif == null ? "—" : md.has_exif ? tr("Yes") : md.metadata_stripped ? <span className="text-warn">{tr("None. Common after an upload to social media (indicator)")}</span> : tr("None")],
                      [tr("Preview in the file"), md?.thumb_mismatch == null ? tr("None") : md.thumb_mismatch ? <span className="text-warn">{tx("Differs from the picture, may be edited: difference {0} of 64 (indicator)", md.thumb_distance)}</span> : tr("Matches the picture (difference {0} of 64)", md.thumb_distance)],
                    ] as [string, React.ReactNode][])
                  : []),
                [tr("Duplicates"), data.duplicate_groups.length ? data.duplicate_groups.map((g) => <DupLink key={g.group_id} g={g} />) : tr("None found")],
              ]}
            />
            {(ev.kind === "image" || ev.kind === "video") && <FileMarks id={ev.id} />}
            <Provenance data={data} />
            {(ev.kind === "image" || ev.kind === "video") && <DerivedFiles id={ev.id} />}
            <Facts
              title={tr("File")}
              rows={[
                [tr("SHA-256"), <HashLine key="s" v={ev.sha256} />],
                [tr("MD5"), <HashLine key="m" v={ev.md5} />],
                [tr("Size"), `${formatBytes(ev.size)} (${ev.size.toLocaleString("en-US")} bytes)`],
                [tr("Type"), `${ev.mime} `],
                [tr("Imported"), formatTime(ev.imported_at, zone)],
                [tr("Source"), <span key="src" className="mono break-all text-muted">{ev.original_path || ev.original_name}</span>],
                [tr("Last changed"), ev.source_mtime ? formatTime(ev.source_mtime, zone) : tr("Unknown")],
                [tr("Stored as"), <span key="st" className="mono break-all text-muted">{ev.stored_path}</span>],
              ]}
            />
            <Notes id={ev.id} notes={ev.notes} />
          </Tabs.Content>

          <Tabs.Content value="exif">
            {md?.exiftool ? (
              <>
                <input className="input mb-3" placeholder={tr("Filter tags…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <JsonTree data={md.exiftool} filter={filter} />
              </>
            ) : (
              <div className="text-sm text-muted">{tr("No metadata for this file.")}</div>
            )}
          </Tabs.Content>

          <Tabs.Content value="Video and sound">
            {md?.ffprobe ? <JsonTree data={md.ffprobe} /> : <div className="text-sm text-muted">{tr("Only videos and sound files have these details.")}</div>}
          </Tabs.Content>

          <Tabs.Content value="hashes" className="space-y-4">
            <Facts rows={[[tr("SHA-256"), <HashLine key="s" v={ev.sha256} />], [tr("MD5"), <HashLine key="m" v={ev.md5} />], [tr("SHA-256 of the pixels"), md?.pixel_sha256 ? <HashLine key="p" v={md.pixel_sha256} /> : "—"]]} />
            {data.hashes.length > 0 && (
              <div className="overflow-hidden rounded-md border border-line">
                <table className="w-full text-xs">
                  <thead className="bg-panel-2 text-xs text-faint">
                    <tr><th className="px-3 py-1.5 text-start font-medium">{tr("Frame")}</th><th className="px-3 py-1.5 text-start font-medium">{tr("Time")}</th><th className="px-3 py-1.5 text-start font-medium">{tr("pHash")}</th><th className="px-3 py-1.5 text-start font-medium">{tr("dHash")}</th><th className="px-3 py-1.5 text-start font-medium">{tr("aHash")}</th></tr>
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
                <div className="label">{tr("JPEG compression tables")}</div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {Object.entries(md.jpeg_qtables).map(([k, t]) => (
                    <div key={k} className="rounded-md border border-line p-2">
                      <div className="mb-1 text-xs text-faint">{tx("Table {0} {1}", k, k === "0" ? tr("(luminance)") : tr("(chrominance)"))}</div>
                      <div className="mono grid grid-cols-8 gap-x-2 text-xs">{t.map((v, i) => <span key={i} className="text-end">{v}</span>)}</div>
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
      className="mono flex max-w-full items-center gap-1.5 text-start break-all hover:text-accent"
      onClick={() => {
        void navigator.clipboard.writeText(v);
        toast.info(tr("Copied"), v);
      }}
      title={tr("Copy")}
    >
      {v} <Copy className="h-3 w-3 shrink-0 text-faint" />
    </button>
  );
}

const METHOD_LABEL: Record<string, string> = { pixels: tr("same picture"), phash: tr("similar picture"), video_keyframes: tr("similar video") };

function DupLink({ g }: { g: EvidenceDetail["duplicate_groups"][number] }) {
  const setOpen = useUi((s) => s.setOpenEvidence);
  return (
    <div className="text-xs">
      {tx("{0} with ", <span className="chip bg-warn/15 text-warn">{METHOD_LABEL[g.method] ?? g.method}</span>)}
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
      toast.success(tr("Note saved"));
      void qc.invalidateQueries({ queryKey: ["evidence-detail", id] });
    },
    onError: (e) => toast.error(tr("Could not save note"), errorMessage(e)),
  });
  return (
    <div>
      <div className="label">{tr("Your notes (changes are logged)")}</div>
      <textarea className="input h-auto min-h-[70px] py-2" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <button className="btn btn-sm" disabled={value === notes || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{tr(" Save note")}
        </button>
      </div>
    </div>
  );
}

const CAPTURE_ROLE: Record<string, string> = { png: tr("full-page screenshot"), html: tr("page HTML"), mhtml: tr("MHTML archive"), json: tr("page details"), media: tr("media downloaded with yt-dlp") };

/** Subject account, posts this file belongs to (with what the platform export recorded) and the capture that produced it. */
function Provenance({ data }: { data: EvidenceDetail }) {
  const zone = useDisplayZone();
  const openPost = useUi((s) => s.setOpenPost);
  const { account, posts, capture } = data;
  if (!account && !posts.length && !capture) return null;
  return (
    <div data-testid="evidence-provenance">
      <div className="label">{tr("Where it came from")}</div>
      <div className="space-y-2 text-[13px]">
        {account && (
          <div className="flex gap-3"><span className="w-[140px] shrink-0 text-muted">{tr("Account")}</span><span>{platformLabel(account.platform)} · @{account.handle}{account.display_name ? ` (${account.display_name})` : ""}</span></div>
        )}
        {capture && (
          <div className="flex gap-3">
            <span className="w-[140px] shrink-0 text-muted">{tr("Saved page")}</span>
            <span className="min-w-0">
              {tx("{0} of {1}{2}", CAPTURE_ROLE[capture.role] ?? capture.role, <span className="mono break-all text-xs">{capture.final_url || capture.url}</span>, <span className="block text-xs text-faint">{tx("saved {0}{1} · saved page #{2}", formatTime(capture.captured_at, zone), capture.http_status != null ? tr(" · HTTP {0}", capture.http_status) : "", capture.id)}</span>)}
            </span>
          </div>
        )}
        {posts.map((p) => {
          const m = p.export_media;
          const recorded = [
            m.taken_at_utc && tr("taken {0}", formatTime(m.taken_at_utc, zone)),
            m.uploaded_at_utc && tr("uploaded {0}", formatTime(m.uploaded_at_utc, zone)),
            m.upload_ip && tr("upload IP {0}", m.upload_ip),
            m.camera,
            m.lat != null && `${m.lat.toFixed(5)}, ${m.lon?.toFixed(5)}`,
          ].filter(Boolean);
          return (
            <div key={p.post_id} className="rounded-md border border-line p-3" data-testid="evidence-post-link">
              <button className="block w-full text-start" onClick={() => openPost(p.post_id)}>
                <div className="flex items-center gap-2 text-xs">
                  <span className="chip bg-accent/12 text-accent">{platformLabel(p.platform)}</span>
                  <span className="font-medium">{tx("Post #{0}", p.post_id)}</span>
                  <span className="flex-1" />
                  <span className="mono text-muted">{p.posted_at_utc ? formatTime(p.posted_at_utc, zone, { seconds: false }) : tr("no posted time")}</span>
                </div>
                <p className={`mt-1.5 line-clamp-2 text-[13px] ${p.text ? "" : "text-faint italic"}`} dir="auto">{p.text || p.title || tr("No text")}</p>
              </button>
              {recorded.length > 0 && (
                <div className="mt-2 border-t border-line pt-2 text-xs">
                  <span className="text-muted">{tr("From the social media export: ")}</span>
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
  if (isPending) return <div className="text-xs text-muted">{tr("Loading saved versions…")}</div>;
  if (isError && !data)
    return (
      <div className="flex items-center gap-2 text-xs text-muted" role="alert">
        {tr("Could not load the versions saved in the viewer.")}
        <button className="btn btn-sm" onClick={() => void refetch()}>{tr("Try again")}</button>
      </div>
    );
  if (!data.length) return null;
  return (
    <div data-testid="derived-files">
      <div className="label">{tx("Made in the viewer ({0})", data.length)}</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
        {data.map((d) => (
          <button
            key={d.id}
            className="overflow-hidden rounded-md border border-line bg-panel-2 text-start text-xs hover:border-accent/60"
            onClick={() => openViewer({ id, recipe: d.recipe, frame: d.frame_index })}
            title={d.recipe.length ? tr("Open in the viewer with the same steps") : tr("Open this frame in the viewer")}
          >
            <img src={caseUrl(`/api/viewer/derived/${d.id}/thumb?max_side=200`)} alt="" className="h-24 w-full bg-bg object-contain" />
            <div className="p-1.5">
              <div className="truncate font-medium" title={autoName(d.label)}>{autoName(d.label)}</div>
              <div className="text-faint">#{d.id} · {d.kind === "frame" ? tr("frame") : tr("version")} · {formatTime(d.created_at, zone, { seconds: false })}</div>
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
        <div key={g.maker + g.zoomed}><strong className="font-semibold">{g.maker}</strong> {g.names.join(", ")}{g.zoomed && <span className="text-muted">{tr(" (with the zoomed display)")}</span>}{g.unsure.length > 0 && <span className="text-muted">{tx(", maybe {0}", g.unsure.join(", "))}</span>}</div>
      ))}
      <div className="text-xs leading-relaxed text-muted"><span className={s.confidence === "low" ? "text-warn" : ""}>{tx("Indicator, {0} confidence.", s.confidence)}</span> {s.why.join(" ")} {s.method}</div>
    </div>
  );
}
