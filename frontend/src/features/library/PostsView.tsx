import { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, MessageSquareText, Search } from "lucide-react";
import { get, type Post } from "@/lib/api";
import { PLATFORMS, SOURCE_LABEL } from "@/lib/accounts";
import { useDisplayZone } from "@/lib/queries";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { PostCard } from "@/features/posts/PostCard";
import { AccountFilter } from "./LibraryPage";
import { plural } from "@/lib/format";

const LIMIT = 200;

export function PostsView({ account, setAccount }: { account: string; setAccount: (a: string) => void }) {
  const zone = useDisplayZone();
  const [q, setQ] = useState("");
  const [platform, setPlatform] = useState("");
  const [source, setSource] = useState("");
  const [media, setMedia] = useState("");
  const [desc, setDesc] = useState(false);
  const [limit, setLimit] = useState(LIMIT);
  const p = new URLSearchParams({ sort: "posted", desc: String(desc), limit: String(limit) });
  if (q.trim()) p.set("q", q.trim());
  if (platform) p.set("platform", platform);
  if (source) p.set("source", source);
  if (media) p.set("has_media", media);
  if (account) p.set("account_id", account);
  const query = useQuery({
    queryKey: ["posts", p.toString()],
    queryFn: () => get<{ total: number; items: Post[] }>(`/api/posts?${p.toString()}`),
    placeholderData: keepPreviousData,
  });
  const filtered = !!(q || platform || source || media || account);
  const total = query.data?.total ?? 0;

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-faint" />
          <input className="input pl-8" placeholder="Search post text, title, URL" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search posts" />
        </div>
        <AccountFilter value={account} onChange={setAccount} />
        <select className="input w-36" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
          <option value="">Any platform</option>
          {PLATFORMS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
        <select className="input w-44" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Post source">
          <option value="">Any source</option>
          {["fb_export", "ig_export", "tiktok_export", "manual"].map((k) => <option key={k} value={k}>{SOURCE_LABEL[k] ?? k}</option>)}
        </select>
        <select className="input w-36" value={media} onChange={(e) => setMedia(e.target.value)} aria-label="Media">
          <option value="">Any media</option>
          <option value="true">With media</option>
          <option value="false">Text only</option>
        </select>
        <button className="btn btn-sm" onClick={() => setDesc(!desc)} title="Sort by posted time">
          {desc ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpNarrowWide className="h-4 w-4" />} {desc ? "Newest first" : "Oldest first"}
        </button>
        <span className="ml-auto text-xs text-muted">{query.data ? `${plural(total, "post")}${filtered ? " (filtered)" : ""}, times in ${zone}` : ""}</span>
      </div>
      {query.isLoading ? <Loading /> : query.error ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : total === 0 ? (
        filtered ? <EmptyState icon={<MessageSquareText className="h-8 w-8" />} title="No posts match these filters" /> : (
          <EmptyState icon={<MessageSquareText className="h-8 w-8" />} title="No posts yet" body="Import a Facebook, Instagram or TikTok export, or add a post by hand." action={<Link className="btn btn-primary" to="/collect?tab=facebook">Import an export</Link>} />
        )
      ) : (
        <>
          <div className="grid items-start gap-4 xl:grid-cols-2" data-testid="posts-list">
            {query.data!.items.map((x) => <PostCard key={x.id} p={x} />)}
          </div>
          {total > query.data!.items.length && (
            <div className="flex justify-center"><button className="btn" onClick={() => setLimit(limit + LIMIT)}>Show more ({total - query.data!.items.length} left)</button></div>
          )}
        </>
      )}
    </div>
  );
}
