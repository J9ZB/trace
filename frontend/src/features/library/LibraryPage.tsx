import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Clock, Images, LayoutGrid, List, MapPin, Search } from "lucide-react";
import { get, type LibraryItem } from "@/lib/api";
import { useDisplayZone } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { formatBytes, formatDuration } from "@/lib/format";
import { EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";
import { KindChip, Thumb } from "@/components/evidence";

const PAGE = 120;
type View = "grid" | "list";

function loadView(): View {
  try {
    return localStorage.getItem("trace.libraryView") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function LibraryPage() {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const [view, setViewState] = useState<View>(loadView);
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [gps, setGps] = useState("");
  const [analysed, setAnalysed] = useState("");
  const [sort, setSort] = useState("id");
  const [desc, setDesc] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQ(qInput.trim()), 250);
    return () => clearTimeout(t);
  }, [qInput]);

  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem("trace.libraryView", v);
    } catch {
      /* ignore */
    }
  };

  const params = useMemo(() => {
    const p = new URLSearchParams({ sort, desc: String(desc), limit: String(PAGE) });
    if (q) p.set("q", q);
    if (kind) p.set("kind", kind);
    if (gps) p.set("has_gps", gps);
    if (analysed) p.set("analysed", analysed);
    return p.toString();
  }, [q, kind, gps, analysed, sort, desc]);

  const query = useInfiniteQuery({
    queryKey: ["library", params],
    queryFn: ({ pageParam }) => get<{ total: number; items: LibraryItem[] }>(`/api/evidence?${params}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((a, p) => a + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;
  const filtered = !!(q || kind || gps || analysed);

  return (
    <>
      <PageHeader
        title="Library"
        subtitle={query.data ? `${total.toLocaleString("en-US")} item${total === 1 ? "" : "s"}${filtered ? " match the filters" : ""} · times in ${zone}` : "All evidence in this case"}
        actions={
          <div className="flex rounded-md border border-line-strong p-0.5">
            <button className={`rounded px-2 py-1 ${view === "grid" ? "bg-raised text-accent" : "text-faint"}`} onClick={() => setView("grid")} aria-label="Grid view" aria-pressed={view === "grid"}>
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button className={`rounded px-2 py-1 ${view === "list" ? "bg-raised text-accent" : "text-faint"}`} onClick={() => setView("list")} aria-label="List view" aria-pressed={view === "list"}>
              <List className="h-4 w-4" />
            </button>
          </div>
        }
      />
      <div className="space-y-4 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-4 w-4 text-faint" />
            <input className="input pl-8" placeholder="Search name, hash, camera, notes…" value={qInput} onChange={(e) => setQInput(e.target.value)} />
          </div>
          <select className="input w-36" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind">
            <option value="">All kinds</option>
            {["image", "video", "audio", "document", "model3d", "other"].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <select className="input w-36" value={gps} onChange={(e) => setGps(e.target.value)} aria-label="Location">
            <option value="">Any location</option>
            <option value="true">Has GPS</option>
            <option value="false">No GPS</option>
          </select>
          <select className="input w-40" value={analysed} onChange={(e) => setAnalysed(e.target.value)} aria-label="Analysis state">
            <option value="">Analysed or not</option>
            <option value="true">Analysed</option>
            <option value="false">Not analysed yet</option>
          </select>
          <select className="input w-40" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort by">
            <option value="id">Sort: import order</option>
            <option value="captured">Sort: capture time</option>
            <option value="name">Sort: name</option>
            <option value="size">Sort: size</option>
          </select>
          <button className="btn" onClick={() => setDesc(!desc)} aria-label={desc ? "Descending" : "Ascending"} title={desc ? "Descending" : "Ascending"}>
            {desc ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpNarrowWide className="h-4 w-4" />}
          </button>
        </div>

        {query.isLoading ? (
          <Loading />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          <div className="panel">
            {filtered ? (
              <EmptyState title="Nothing matches these filters" />
            ) : (
              <EmptyState
                icon={<Images className="h-9 w-9" strokeWidth={1.4} />}
                title="No evidence yet"
                body="Import files on the Collect screen. They are hashed and analysed automatically."
                action={<Link to="/collect" className="btn btn-primary">Go to Collect</Link>}
              />
            )}
          </div>
        ) : view === "grid" ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3" data-testid="library-grid">
            {items.map((it) => (
              <button key={it.id} onClick={() => open(it.id)} className="group overflow-hidden rounded-lg border border-line bg-panel text-left transition-colors hover:border-accent/60">
                <div className="relative">
                  <Thumb id={it.id} kind={it.kind} hasThumb={it.has_thumb} className="aspect-[4/3] w-full" />
                  {it.duration != null && it.kind !== "image" && (
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] tabular-nums">{formatDuration(it.duration)}</span>
                  )}
                  {it.gps_lat != null && (
                    <span className="absolute top-1.5 right-1.5 rounded bg-black/70 p-1" title={`${it.gps_lat.toFixed(5)}, ${it.gps_lon?.toFixed(5)}`}>
                      <MapPin className="h-3 w-3 text-accent" />
                    </span>
                  )}
                  {!it.analysed && <span className="absolute top-1.5 left-1.5 chip bg-black/70 text-warn">not analysed</span>}
                </div>
                <div className="p-2.5">
                  <div className="truncate text-[13px] font-medium" title={it.original_name}>{it.original_name}</div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-faint">
                    <KindChip kind={it.kind} />
                    <span className="truncate">{formatBytes(it.size)}</span>
                  </div>
                  <div className={`mt-1 flex items-center gap-1 truncate text-[11px] ${it.capture_time_weak ? "text-warn" : "text-muted"}`} title={it.capture_time_weak ? "Weak time source: file modified time" : "Capture time"}>
                    <Clock className="h-3 w-3 shrink-0" />
                    {it.capture_time_utc ? formatTime(it.capture_time_utc, zone, { seconds: false }) : "No capture time"}
                  </div>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="panel overflow-hidden">
            <table className="w-full text-left text-xs" data-testid="library-list">
              <thead className="bg-panel-2 text-[11px] text-faint">
                <tr>
                  <th className="w-14 px-3 py-2 font-medium" />
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Kind</th>
                  <th className="px-3 py-2 font-medium">Captured</th>
                  <th className="px-3 py-2 font-medium">Dimensions / duration</th>
                  <th className="px-3 py-2 font-medium">GPS</th>
                  <th className="px-3 py-2 font-medium">Size</th>
                  <th className="px-3 py-2 font-medium">SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id} onClick={() => open(it.id)} className="cursor-pointer border-t border-line hover:bg-raised">
                    <td className="px-3 py-1.5"><Thumb id={it.id} kind={it.kind} hasThumb={it.has_thumb} className="h-8 w-10 rounded" /></td>
                    <td className="max-w-72 truncate px-3 py-1.5 font-medium" title={it.original_name}>{it.original_name}</td>
                    <td className="px-3 py-1.5"><KindChip kind={it.kind} /></td>
                    <td className={`mono px-3 py-1.5 whitespace-nowrap ${it.capture_time_weak ? "text-warn" : ""}`}>
                      {it.capture_time_utc ? formatTime(it.capture_time_utc, zone) : <span className="text-faint">—</span>}
                    </td>
                    <td className="px-3 py-1.5 text-muted">
                      {[it.width ? `${it.width}×${it.height}` : null, it.duration != null ? formatDuration(it.duration) : null].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="mono px-3 py-1.5 text-muted">{it.gps_lat != null ? `${it.gps_lat.toFixed(4)}, ${it.gps_lon?.toFixed(4)}` : "—"}</td>
                    <td className="px-3 py-1.5 tabular-nums text-muted">{formatBytes(it.size)}</td>
                    <td className="mono px-3 py-1.5 text-faint">{it.sha256.slice(0, 12)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {query.hasNextPage && (
          <div className="flex justify-center">
            <button className="btn" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage ? "Loading…" : `Load more (${items.length} of ${total})`}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
