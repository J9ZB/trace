import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { SOURCE_LABEL, accountLabel, useAccounts } from "@/lib/accounts";
import { PostsView } from "./PostsView";
import { SelectionBar } from "./SelectionBar";
import { CapturesView } from "./CapturesView";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Clock, Images, LayoutGrid, List, MapPin, ScanEye, Search } from "lucide-react";
import { get, project, type CaptureRecord, type LibraryItem } from "@/lib/api";
import { useCurrentCase, useDisplayZone } from "@/lib/queries";
import { useUi } from "@/lib/stores";
import { formatTime } from "@/lib/time";
import { formatBytes, formatDuration, plural } from "@/lib/format";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { KindChip, Thumb } from "@/components/evidence";
import { tr } from "@/lib/i18n";

const PAGE = 120;
type View = "grid" | "list";

function loadView(): View {
  try {
    return localStorage.getItem("trace.libraryView") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

const KINDS: [string, string][] = [
  ["image", tr("Pictures")], ["video", tr("Videos")], ["audio", tr("Sound files")], ["document", tr("Documents")],
  ["webcapture", tr("Saved pages")], ["model3d", tr("3D models")], ["other", tr("Other files")],
];

const VIEWS = [
  { id: "media", label: tr("Media") },
  { id: "posts", label: tr("Posts") },
  { id: "captures", label: tr("Saved pages") },
] as const;

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.id === params.get("view"))?.id ?? "media";
  const account = params.get("account") ?? "";
  const setAccount = (a: string) => {
    const next = new URLSearchParams(params);
    if (a) next.set("account", a);
    else next.delete("account");
    setParams(next, { replace: true });
  };
  const { data: c } = useCurrentCase();
  const { data: caps } = useQuery({ queryKey: ["captures", "count"], queryFn: () => get<{ total: number; items: CaptureRecord[] }>("/api/collect/captures?limit=1") });
  const counts: Record<string, number | undefined> = { media: c?.evidence_count, posts: c?.post_count, captures: caps?.total };
  return (
    <>
      <div className="border-b border-line px-6 pt-4">
        <div className="flex items-end gap-6">
          <h1 className="title pb-3 text-[34px]">{tr("Library")}</h1>
          <div className="flex gap-1" role="tablist" aria-label={tr("Library views")}>
            {VIEWS.map((v) => (
              <button
                key={v.id}
                role="tab"
                aria-selected={view === v.id}
                onClick={() => {
                  const next = new URLSearchParams(account ? { account } : {});
                  if (v.id !== "media") next.set("view", v.id);
                  setParams(next, { replace: true });
                }}
                className={`-mb-px border-b-2 px-3 pb-2.5 text-[13px] ${view === v.id ? "border-accent font-medium text-accent" : "border-transparent text-muted hover:text-fg"}`}
              >
                {v.label} {counts[v.id] != null && <span className="ms-0.5 text-faint">{counts[v.id]!.toLocaleString("en-US")}</span>}
              </button>
            ))}
          </div>
        </div>
      </div>
      {view === "media" && <MediaView account={account} setAccount={setAccount} />}
      {view === "posts" && <PostsView account={account} setAccount={setAccount} />}
      {view === "captures" && <CapturesView account={account} setAccount={setAccount} />}
    </>
  );
}

export function AccountFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data } = useAccounts();
  if (!data?.length) return null;
  return (
    <select className="input w-44" value={value} onChange={(e) => onChange(e.target.value)} aria-label={tr("Account")}>
      <option value="">{tr("All accounts")}</option>
      {data.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
    </select>
  );
}

function MediaView({ account, setAccount }: { account: string; setAccount: (a: string) => void }) {
  const zone = useDisplayZone();
  const open = useUi((s) => s.setOpenEvidence);
  const openViewer = useUi((s) => s.openViewer);
  const openModel = useUi((s) => s.openModel);
  const [view, setViewState] = useState<View>(loadView);
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);
  const kind = kinds.join();
  // what is ticked stays when the filters change; it belongs to one project
  const [ticked, setTicked] = useState<{ tag: string; items: Map<number, LibraryItem> }>({ tag: "", items: new Map() });
  const chosen = ticked.tag === project.tag ? ticked.items : new Map<number, LibraryItem>();
  const setChosen = (items: Map<number, LibraryItem>) => setTicked({ tag: project.tag, items });
  const from = useRef<number | null>(null);
  const [gps, setGps] = useState("");
  const [analysed, setAnalysed] = useState("");
  const [source, setSource] = useState("");
  const [sort, setSort] = useState("id");
  const [desc, setDesc] = useState(false);

  // One click opens the details, whose backdrop then covers the page. So the second click of a double-click is caught
  // on the window, wherever it lands.
  const picked = useRef<{ item: LibraryItem; at: number } | null>(null);
  const pick = (item: LibraryItem) => {
    picked.current = { item, at: performance.now() };
    open(item.id);
  };
  useEffect(() => {
    const second = (e: MouseEvent) => {
      const last = picked.current;
      if (e.detail !== 2 || !last || performance.now() - last.at > 700) return;
      picked.current = null;
      const { id, kind } = last.item;
      if (kind !== "model3d" && kind !== "image" && kind !== "video") return;
      e.preventDefault();
      open(null);
      if (kind === "model3d") openModel(id);
      else openViewer({ id });
    };
    window.addEventListener("mousedown", second, true);
    return () => window.removeEventListener("mousedown", second, true);
  }, [open, openModel, openViewer]);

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
    if (account) p.set("account_id", account);
    if (source) p.set("source", source);
    return p.toString();
  }, [q, kind, gps, analysed, sort, desc, account, source]);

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
  /** With Shift, everything between the last tick and this one. */
  const tick = (it: LibraryItem, range: boolean) => {
    const next = new Map(chosen);
    const [a, b] = [items.findIndex((i) => i.id === from.current), items.indexOf(it)];
    if (range && a >= 0) for (const i of items.slice(Math.min(a, b), Math.max(a, b) + 1)) next.set(i.id, i);
    else if (!next.delete(it.id)) next.set(it.id, it);
    from.current = it.id;
    setChosen(next);
  };
  const box = (it: LibraryItem, look: string) => (
    <input type="checkbox" className={`h-4.5 w-4.5 cursor-pointer accent-[var(--color-accent)] ${look}`} checked={chosen.has(it.id)} aria-label={tr("Select")} title={tr("Select. With Shift, all in between")} data-testid={`tick-${it.id}`}
      onChange={(e) => tick(it, !!(e.nativeEvent as MouseEvent).shiftKey)} />
  );
  const filtered = !!(q || kind || gps || analysed || account || source);

  return (
    <>
      <div className="flex items-center gap-3 px-6 pt-4 text-xs text-muted">
        <span className="flex-1">{query.data ? tr("{0}{1}, times in {2}", plural(total, "item"), filtered ? tr(" (filtered)") : "", zone) : tr("All your files")}</span>
        <div className="flex rounded-md border border-line-strong p-0.5">
          <button className={`rounded px-2 py-1 ${view === "grid" ? "bg-raised text-accent" : "text-faint"}`} onClick={() => setView("grid")} aria-label={tr("Grid view")} aria-pressed={view === "grid"}>
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button className={`rounded px-2 py-1 ${view === "list" ? "bg-raised text-accent" : "text-faint"}`} onClick={() => setView("list")} aria-label={tr("List view")} aria-pressed={view === "list"}>
            <List className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="space-y-4 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-2 start-2.5 h-4 w-4 text-faint" />
            <input className="input ps-8" placeholder={tr("Search name, camera, notes…")} value={qInput} onChange={(e) => setQInput(e.target.value)} />
          </div>
          <select className="input w-32" value={gps} onChange={(e) => setGps(e.target.value)} aria-label={tr("Location")}>
            <option value="">{tr("Any location")}</option>
            <option value="true">{tr("With location")}</option>
            <option value="false">{tr("Without location")}</option>
          </select>
          <AccountFilter value={account} onChange={setAccount} />
          <select className="input w-37" value={source} onChange={(e) => setSource(e.target.value)} aria-label={tr("Source")}>
            <option value="">{tr("Any source")}</option>
            {Object.entries(SOURCE_LABEL).filter(([k]) => k !== "manual").map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select className="input w-37" value={analysed} onChange={(e) => setAnalysed(e.target.value)} aria-label={tr("Analysis state")}>
            <option value="">{tr("Any state")}</option>
            <option value="true">{tr("Analysed")}</option>
            <option value="false">{tr("Not analysed yet")}</option>
          </select>
          <select className="input w-37" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={tr("Sort by")}>
            <option value="id">{tr("Sort: import order")}</option>
            <option value="captured">{tr("Sort: date taken")}</option>
            <option value="name">{tr("Sort: name")}</option>
            <option value="size">{tr("Sort: size")}</option>
          </select>
          <button className="btn" onClick={() => setDesc(!desc)} aria-label={desc ? tr("Descending") : tr("Ascending")} title={desc ? tr("Descending") : tr("Ascending")}>
            {desc ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpNarrowWide className="h-4 w-4" />}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("Kind")}>
          <button className={`btn btn-sm ${kinds.length ? "btn-ghost" : "border-accent/50 text-accent"}`} aria-pressed={!kinds.length} onClick={() => setKinds([])}>{tr("All kinds")}</button>
          {KINDS.map(([k, l]) => (
            <button key={k} className={`btn btn-sm ${kinds.includes(k) ? "border-accent/50 text-accent" : "btn-ghost"}`} aria-pressed={kinds.includes(k)} onClick={() => setKinds((o) => KINDS.map(([x]) => x).filter((x) => (x === k ? !o.includes(k) : o.includes(x))))}>{l}</button>
          ))}
        </div>

        {query.isLoading ? (
          <Loading />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          <div className="panel">
            {filtered ? (
              <EmptyState title={tr("Nothing matches these filters")} />
            ) : (
              <EmptyState
                icon={<Images className="h-9 w-9" strokeWidth={1.4} />}
                title={tr("No files yet")}
                body={tr("Drop files anywhere, or choose them on the Import screen.")}
                action={<Link to="/collect" className="btn btn-primary">{tr("Import files")}</Link>}
              />
            )}
          </div>
        ) : view === "grid" ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3" data-testid="library-grid">
            {items.map((it) => (
              <div key={it.id} className={`group relative overflow-hidden rounded-lg border bg-panel transition-colors hover:border-accent/60 ${chosen.has(it.id) ? "border-accent" : "border-line"}`}>
              {(it.kind === "image" || it.kind === "video" || it.kind === "model3d") && (
                <button
                  className="absolute top-9 left-1/2 z-10 -translate-x-1/2 rounded bg-black/75 px-2.5 py-1 text-xs text-fg opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                  onClick={() => (it.kind === "model3d" ? openModel(it.id) : openViewer({ id: it.id }))}
                  title={it.kind === "model3d" ? tr("Open in the 3D window") : tr("Open in the viewer (zoom, filters, editing checks)")}
                >
                  <ScanEye className="me-1 inline h-3 w-3" />{tr("View")}
                </button>
              )}
              <button onClick={() => pick(it)} className="block w-full text-start">
                <div className="relative">
                  <Thumb id={it.id} kind={it.kind} hasThumb={it.has_thumb} className="aspect-[4/3] w-full" />
                  {it.duration != null && it.kind !== "image" && (
                    <span className="absolute end-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] tabular-nums">{formatDuration(it.duration)}</span>
                  )}
                  {it.gps_lat != null && (
                    <span className="absolute top-1.5 end-1.5 rounded bg-black/70 p-1" title={`${it.gps_lat.toFixed(5)}, ${it.gps_lon?.toFixed(5)}`}>
                      <MapPin className="h-3 w-3 text-accent" />
                    </span>
                  )}
                  {!it.analysed && <span className="absolute top-1.5 start-1.5 chip bg-black/70 text-warn">{tr("not analysed")}</span>}
                </div>
                <div className="p-2.5 pe-8">
                  <div className="truncate text-[13px] font-medium" title={it.original_name}>{it.original_name}</div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-faint">
                    <KindChip kind={it.kind} />
                    <span className="truncate">{formatBytes(it.size)}</span>
                  </div>
                  <div className={`mt-1 flex items-center gap-1 truncate text-xs ${it.capture_time_weak ? "text-warn" : "text-muted"}`} title={it.capture_time_weak ? tr("Only the date of the file is known, not when it was taken") : tr("Date taken")}>
                    <Clock className="h-3 w-3 shrink-0" />
                    {it.capture_time_utc ? formatTime(it.capture_time_utc, zone, { seconds: false, offset: false }) : tr("No date")}
                  </div>
                </div>
              </button>
              {box(it, `absolute end-2.5 bottom-2.5 z-10 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 ${chosen.size ? "" : "opacity-40"}`)}
              </div>
            ))}
          </div>
        ) : (
          <div className="panel overflow-hidden">
            <table className="w-full text-start text-xs" data-testid="library-list">
              <thead className="bg-panel-2 text-xs text-faint">
                <tr>
                  <th className="w-9 ps-3" />
                  <th className="w-14 px-3 py-2 font-medium" />
                  <th className="px-3 py-2 font-medium">{tr("Name")}</th>
                  <th className="px-3 py-2 font-medium">{tr("Kind")}</th>
                  <th className="px-3 py-2 font-medium">{tr("Taken")}</th>
                  <th className="px-3 py-2 font-medium">{tr("Dimensions / duration")}</th>
                  <th className="px-3 py-2 font-medium">{tr("GPS")}</th>
                  <th className="px-3 py-2 font-medium">{tr("Size")}</th>
                  <th className="px-3 py-2 font-medium">{tr("SHA-256")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id} onClick={() => pick(it)} className="cursor-pointer border-t border-line hover:bg-raised">
                    <td className="ps-3" onClick={(e) => e.stopPropagation()}>{box(it, "block")}</td>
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
              {query.isFetchingNextPage ? tr("Loading…") : tr("Load more ({0} of {1})", items.length, total)}
            </button>
          </div>
        )}
        {chosen.size > 0 && (
          <SelectionBar
            items={[...chosen.values()]} shown={items.length + [...chosen.keys()].filter((id) => !items.some((i) => i.id === id)).length}
            onAll={() => setChosen(new Map([...chosen, ...items.map((i) => [i.id, i] as const)]))} onClear={() => setChosen(new Map())}
          />
        )}
      </div>
    </>
  );
}
