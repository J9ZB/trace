import { AlertTriangle, ExternalLink, Hash, Link2, MapPin, Paperclip } from "lucide-react";
import type { Post } from "@/lib/api";
import { useUi } from "@/lib/stores";
import { useDisplayZone } from "@/lib/queries";
import { SOURCE_LABEL, platformLabel } from "@/lib/accounts";
import { formatTime } from "@/lib/time";
import { Thumb } from "@/components/evidence";
import { plural } from "@/lib/format";
import { tr, tx } from "@/lib/i18n";
import { safeUrl } from "@/lib/safeUrl";

export const KIND_LABEL: Record<string, string> = {
  post: tr("Post"),
  album: tr("Album"),
  video: tr("Video"),
  photo: tr("Photo"),
  reel: tr("Reel"),
  story: tr("Story"),
  manual: tr("Added by hand"),
};

export function PostTime({ p }: { p: Pick<Post, "posted_at_utc" | "posted_time_source"> }) {
  const zone = useDisplayZone();
  if (!p.posted_at_utc) return <span className="text-faint">{tr("No posted time")}</span>;
  return (
    <span className="mono" title={p.posted_time_source}>
      {formatTime(p.posted_at_utc, zone, { seconds: false })}
    </span>
  );
}

/** One post as a card: who, when, what, attached media. Clicking opens the post drawer. */
export function PostCard({ p }: { p: Post }) {
  const openPost = useUi((s) => s.setOpenPost);
  const openEv = useUi((s) => s.setOpenEvidence);
  const missing = p.media.filter((m) => m.missing).length;
  const shown = p.media.filter((m) => !m.missing).slice(0, 6);
  return (
    <article className="panel overflow-hidden" data-testid="post-card">
      <button className="block w-full p-4 pb-3 text-start hover:bg-raised/40" onClick={() => openPost(p.id)}>
        <div className="flex items-center gap-2 text-xs">
          <span className="chip bg-accent/12 text-accent">{platformLabel(p.platform)}</span>
          <span className="chip bg-raised text-muted">{KIND_LABEL[p.kind] ?? p.kind}</span>
          {p.account && <span className="truncate font-medium">@{p.account.handle}</span>}
          <span className="flex-1" />
          <PostTime p={p} />
        </div>
        {p.title && p.kind !== "post" && <div className="mt-2 text-[13px] font-semibold" dir="auto">{p.title}</div>}
        <p className={`mt-2 line-clamp-4 text-[13px] leading-relaxed whitespace-pre-wrap ${p.text ? "" : "text-faint italic"}`} dir="auto">
          {p.text || tr("No text")}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {p.hashtags.length > 0 && (
            <span className="flex items-center gap-1"><Hash className="h-3 w-3" />{p.hashtags.slice(0, 5).join(" #")}</span>
          )}
          {p.place?.name && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{p.place.name}</span>}
          {p.links.length > 0 && <span className="flex items-center gap-1"><Link2 className="h-3 w-3" />{plural(p.links.length, "link")}</span>}
          {p.media.length > 0 && <span className="flex items-center gap-1"><Paperclip className="h-3 w-3" />{p.media.length}</span>}
          {missing > 0 && <span className="flex items-center gap-1 text-warn"><AlertTriangle className="h-3 w-3" />{tx("{0} missing", missing)}</span>}
          <span className="ms-auto text-faint">{SOURCE_LABEL[p.source] ?? p.source}</span>
        </div>
      </button>
      {shown.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto px-4 pb-4">
          {shown.map((m) => (
            <button key={m.id} className="shrink-0 overflow-hidden rounded border border-line hover:border-accent/60" onClick={() => m.evidence_id && openEv(m.evidence_id)} title={m.original_name}>
              <Thumb id={m.evidence_id!} kind={m.kind ?? "other"} hasThumb={m.has_thumb} className="h-20 w-24" />
            </button>
          ))}
          {p.media.length - missing > shown.length && <span className="self-center px-2 text-xs text-faint">+{p.media.length - missing - shown.length}</span>}
        </div>
      )}
      {p.post_url && (
        <div className="border-t border-line px-4 py-2 text-xs">
          <a className="mono flex items-center gap-1 truncate text-muted hover:text-accent" href={safeUrl(p.post_url) ?? undefined} target="_blank" rel="noreferrer noopener">
            <ExternalLink className="h-3 w-3 shrink-0" /> {p.post_url}
          </a>
        </div>
      )}
    </article>
  );
}
