import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, Loader2, MapPin, X } from "lucide-react";
import { PinButton } from "@/features/pinned/PinButton";
import { SendToBoard } from "@/features/board/send";
import { get, patch, type PostDetail } from "@/lib/api";
import { toast, useUi } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { SOURCE_LABEL, platformLabel } from "@/lib/accounts";
import { errorMessage } from "@/lib/format";
import { formatTime } from "@/lib/time";
import { ErrorState, Loading } from "@/components/ui";
import { JsonTree, Thumb } from "@/components/evidence";
import { KIND_LABEL } from "./PostCard";

export function PostDrawer() {
  const id = useUi((s) => s.openPost);
  const setId = useUi((s) => s.setOpenPost);
  return (
    <Dialog.Root open={id !== null} onOpenChange={(o) => !o && setId(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed top-0 right-0 z-40 flex h-full w-[min(720px,92vw)] flex-col border-l border-line-strong bg-panel shadow-2xl" aria-describedby={undefined} data-testid="post-drawer">
          {id !== null && <Body id={id} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Body({ id }: { id: number }) {
  const zone = useDisplayZone();
  const openEv = useUi((s) => s.setOpenEvidence);
  const { data: p, isLoading, error, refetch } = useQuery({ queryKey: ["post", id], queryFn: () => get<PostDetail>(`/api/posts/${id}`) });
  if (isLoading) return <Loading />;
  if (error || !p) return <ErrorState error={error ?? "Not found"} onRetry={() => refetch()} />;

  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <span className="chip bg-accent/12 text-accent">{platformLabel(p.platform)}</span>
        <Dialog.Title className="min-w-0 flex-1 truncate text-[15px] font-semibold">
          {KIND_LABEL[p.kind] ?? p.kind} {p.account ? `by @${p.account.handle}` : ""}
        </Dialog.Title>
        <span className="text-xs text-faint">post #{p.id}</span>
        <PinButton kind="post" id={p.id} />
        <SendToBoard type="post" refId={p.id} />
        <Dialog.Close className="text-faint hover:text-fg" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
      </div>
      <Tabs.Root defaultValue="post" className="flex min-h-0 flex-1 flex-col">
        <Tabs.List className="flex shrink-0 gap-1 border-b border-line px-5">
          {[["post", "Post"], ["raw", "Export JSON"], ["history", `History (${p.audit.length})`]].map(([v, l]) => (
            <Tabs.Trigger key={v} value={v} className="-mb-px border-b-2 border-transparent px-3 py-2 text-[13px] text-muted data-[state=active]:border-accent data-[state=active]:text-accent">{l}</Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <Tabs.Content value="post" className="space-y-5">
            {p.title && <div className="text-[15px] font-semibold" dir="auto">{p.title}</div>}
            <p className={`text-[14px] leading-relaxed whitespace-pre-wrap ${p.text ? "" : "text-faint italic"}`} dir="auto" data-testid="post-text">{p.text || "No text"}</p>
            <dl className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
              <dt className="text-muted">Posted</dt>
              <dd>{p.posted_at_utc ? <span className="mono">{formatTime(p.posted_at_utc, zone)}</span> : "—"}<div className="text-xs text-faint">{p.posted_time_source}{p.posted_time_input ? ` · typed: ${p.posted_time_input}` : ""}</div></dd>
              <dt className="text-muted">Account</dt>
              <dd>{p.account ? `@${p.account.handle}${p.account.display_name ? ` · ${p.account.display_name}` : ""}` : "—"}</dd>
              {p.post_url && (<><dt className="text-muted">URL</dt><dd><a className="mono flex items-center gap-1 break-all text-accent" href={p.post_url} target="_blank" rel="noreferrer noopener">{p.post_url}<ExternalLink className="h-3 w-3 shrink-0" /></a></dd></>)}
              {p.hashtags.length > 0 && (<><dt className="text-muted">Hashtags</dt><dd>{p.hashtags.map((h) => <span key={h} className="chip mr-1 bg-raised">#{h}</span>)}</dd></>)}
              {p.mentions.length > 0 && (<><dt className="text-muted">Mentions</dt><dd>{p.mentions.map((h) => <span key={h} className="chip mr-1 bg-raised">@{h}</span>)}</dd></>)}
              {p.links.length > 0 && (<><dt className="text-muted">Links</dt><dd className="space-y-0.5">{p.links.map((l) => <a key={l} className="mono block break-all text-xs text-accent" href={l} target="_blank" rel="noreferrer noopener">{l}</a>)}</dd></>)}
              {p.place && (<><dt className="text-muted">Place</dt><dd className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5 text-accent" />{p.place.name}{p.place.lat != null && <span className="mono text-faint"> · {p.place.lat.toFixed(5)}, {p.place.lon?.toFixed(5)}</span>}</dd></>)}
              <dt className="text-muted">Source</dt>
              <dd className="min-w-0 text-muted">{SOURCE_LABEL[p.source] ?? p.source}<div className="mono text-xs break-all text-faint">{p.source_ref}</div></dd>
              <dt className="text-muted">Recorded</dt>
              <dd className="mono text-muted">{formatTime(p.created_at, zone)}</dd>
            </dl>
            {p.media.length > 0 && (
              <div>
                <div className="label">Media ({p.media.length})</div>
                <div className="space-y-2">
                  {p.media.map((m) => (
                    <div key={m.id} className="flex gap-3 rounded-md border border-line p-2" data-testid="post-media">
                      {m.missing ? (
                        <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded bg-warn/10 text-warn"><AlertTriangle className="h-5 w-5" /></div>
                      ) : (
                        <button className="shrink-0 overflow-hidden rounded border border-line hover:border-accent/60" onClick={() => openEv(m.evidence_id!)}>
                          <Thumb id={m.evidence_id!} kind={m.kind ?? "other"} hasThumb={m.has_thumb} className="h-16 w-20" />
                        </button>
                      )}
                      <div className="min-w-0 flex-1 text-xs">
                        <div className="truncate font-medium">{m.original_name}{m.missing && <span className="ml-1 text-warn">— listed in the export, file not found</span>}</div>
                        <div className="mono truncate text-xs text-faint" title={m.uri}>{m.uri}</div>
                        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                          {m.taken_at_utc && <span>taken {formatTime(m.taken_at_utc, zone, { seconds: false })}</span>}
                          {m.uploaded_at_utc && <span>uploaded {formatTime(m.uploaded_at_utc, zone, { seconds: false })}</span>}
                          {m.upload_ip && <span>upload IP <span className="mono">{m.upload_ip}</span></span>}
                          {m.camera && <span>{m.camera}</span>}
                          {m.lat != null && <span className="mono">{m.lat.toFixed(5)}, {m.lon?.toFixed(5)}</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-xs text-faint">Taken / uploaded times, IP and location above are what the platform export recorded, not values read from the files.</p>
              </div>
            )}
            <Notes id={p.id} notes={p.notes} />
          </Tabs.Content>
          <Tabs.Content value="raw"><JsonTree data={p.raw} /></Tabs.Content>
          <Tabs.Content value="history">
            <ol className="space-y-2 text-xs">
              {p.audit.map((a) => (
                <li key={a.id} className="rounded-md border border-line p-2">
                  <div className="flex gap-2"><span className="font-medium">{a.action}</span><span className="flex-1" /><span className="mono text-faint">{formatTime(a.ts_utc, zone)} · {a.actor}</span></div>
                  <pre className="mono mt-1 overflow-x-auto text-xs whitespace-pre-wrap text-muted">{JSON.stringify(a.details, null, 1)}</pre>
                </li>
              ))}
            </ol>
          </Tabs.Content>
        </div>
      </Tabs.Root>
    </>
  );
}

function Notes({ id, notes }: { id: number; notes: string }) {
  const qc = useQueryClient();
  const [v, setV] = useState(notes);
  useEffect(() => setV(notes), [notes]);
  const save = useMutation({
    mutationFn: () => patch<PostDetail>(`/api/posts/${id}`, { notes: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["post", id] });
      void qc.invalidateQueries({ queryKey: ["posts"] });
      toast.success("Notes saved");
    },
    onError: (e) => toast.error("Could not save notes", errorMessage(e)),
  });
  return (
    <div>
      <div className="label">Your notes</div>
      <textarea className="input h-auto min-h-[70px] py-2" value={v} onChange={(e) => setV(e.target.value)} aria-label="Post notes" />
      <div className="mt-2 flex justify-end">
        <button className="btn btn-sm" disabled={v === notes || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save notes
        </button>
      </div>
    </div>
  );
}
