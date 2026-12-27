import { useDeferredValue, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, Search } from "lucide-react";
import { KindChip, Thumb } from "@/components/evidence";
import { Modal } from "@/components/Modal";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { platformLabel, useAccounts } from "@/lib/accounts";
import { get, type CaptureRecord, type LibraryItem, type Post } from "@/lib/api";
import { plural } from "@/lib/format";
import { useDisplayZone } from "@/lib/queries";
import { formatTime } from "@/lib/time";
import type { CardType } from "./model";
import { safeUrl } from "@/lib/safeUrl";
import { tr, tx } from "@/lib/i18n";

export interface NewCard {
  type: CardType;
  ref_id: number | null;
  data: Record<string, unknown>;
}
interface P {
  onClose: () => void;
  onAdd: (cards: NewCard[]) => void;
  /** ids already on the board, by card type */
  used: Record<string, Set<number>>;
}

const KINDS = [["", tr("All kinds")], ["image", tr("Images")], ["video", tr("Videos")], ["audio", tr("Audio")], ["document", tr("Documents")], ["webcapture", tr("Web captures")], ["model3d", tr("3D models")], ["other", tr("Other")]];
const PAGE = 60;

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative flex-1">
      <Search className="pointer-events-none absolute top-2 start-2.5 h-4 w-4 text-faint" />
      <input autoFocus className="input ps-8" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </div>
  );
}

function Footer({ n, onClose, onAdd }: { n: number; onClose: () => void; onAdd: () => void }) {
  return (
    <div className="mt-4 flex items-center justify-end gap-2">
      <span className="flex-1 text-xs text-muted">{n ? tr("{0} selected", n) : tr("Click items to select them")}</span>
      <button className="btn" onClick={onClose}>{tr("Cancel")}</button>
      <button className="btn btn-primary" disabled={!n} onClick={onAdd} data-testid="dialog-add">{tr("Add to board")}</button>
    </div>
  );
}

const toggle = <T,>(m: Map<number, T>, id: number, v: T) => {
  const n = new Map(m);
  if (!n.delete(id)) n.set(id, v);
  return n;
};

export function LibraryDialog({ onClose, onAdd, used, initialKind = "" }: P & { initialKind?: string }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState(initialKind);
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState(new Map<number, string>());
  const dq = useDeferredValue(q.trim());
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["board-library", dq, kind, limit],
    queryFn: () => get<{ total: number; items: LibraryItem[] }>(`/api/evidence?limit=${limit}&desc=true${dq ? `&q=${encodeURIComponent(dq)}` : ""}${kind ? `&kind=${kind}` : ""}`),
    placeholderData: keepPreviousData,
  });
  const add = () => onAdd([...sel].map(([id, k]) => ({ type: k === "model3d" ? "model" : "media", ref_id: id, data: {} })));
  return (
    <Modal title={initialKind === "model3d" ? tr("Add a 3D model from the library") : tr("Add from the library")} onClose={onClose} width={860}>
      <div className="mb-3 flex gap-2">
        <SearchBox value={q} onChange={(v) => { setQ(v); setLimit(PAGE); }} placeholder={tr("Search by file name")} />
        <select className="input w-40" value={kind} onChange={(e) => { setKind(e.target.value); setLimit(PAGE); }} aria-label={tr("Kind")}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
      <div className="h-[46vh] overflow-y-auto">
        {isLoading ? <Loading /> : error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data?.items.length ? (
          <EmptyState title={dq || kind ? tr("Nothing matches") : tr("The library is empty")} body={kind === "model3d" ? tr("Import an OBJ, GLB or PLY file with “From device” or on the Import page.") : tr("Import files with “From device” or on the Import page.")} />
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2">
              {data.items.map((i) => {
                const on = sel.has(i.id);
                return (
                  <button key={i.id} onClick={() => setSel((m) => toggle(m, i.id, i.kind))} aria-pressed={on} title={i.original_name} data-testid="pick-item" className={`relative overflow-hidden rounded-md border text-start ${on ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong"}`}>
                    <Thumb id={i.id} kind={i.kind} hasThumb={i.has_thumb} className="h-24 w-full" fit="contain" />
                    <div className="px-2 py-1.5">
                      <div className="truncate text-xs">{i.original_name}</div>
                      <div className="mt-1 flex items-center gap-1.5"><KindChip kind={i.kind} />{(used.media?.has(i.id) || used.model?.has(i.id)) && <span className="text-[11px] text-faint">{tr("on the board")}</span>}</div>
                    </div>
                    {on && <span className="absolute top-1.5 end-1.5 rounded-full bg-accent p-0.5 text-bg"><Check className="h-3 w-3" /></span>}
                  </button>
                );
              })}
            </div>
            {data.total > data.items.length && limit < 1000 && <button className="btn btn-sm mx-auto mt-3 flex" onClick={() => setLimit((l) => Math.min(1000, l + PAGE * 2))}>{tx("Show more ({0} of {1})", data.items.length, data.total)}</button>}
            {data.total > 1000 && limit >= 1000 && <p className="mt-3 text-center text-xs text-muted">{tx("First 1000 of {0} shown. Search to narrow the list.", data.total)}</p>}
          </>
        )}
      </div>
      <Footer n={sel.size} onClose={onClose} onAdd={add} />
    </Modal>
  );
}

export function PostDialog({ onClose, onAdd, used }: P) {
  const zone = useDisplayZone();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(50);
  const [sel, setSel] = useState(new Map<number, true>());
  const dq = useDeferredValue(q.trim());
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["board-posts", dq, limit],
    queryFn: () => get<{ total: number; items: Post[] }>(`/api/posts?limit=${limit}&desc=true${dq ? `&q=${encodeURIComponent(dq)}` : ""}`),
    placeholderData: keepPreviousData,
  });
  return (
    <Modal title={tr("Add posts")} onClose={onClose} width={680}>
      <div className="mb-3 flex"><SearchBox value={q} onChange={(v) => { setQ(v); setLimit(50); }} placeholder={tr("Search in post text")} /></div>
      <div className="h-[46vh] space-y-1.5 overflow-y-auto">
        {isLoading ? <Loading /> : error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data?.items.length ? (
          <EmptyState title={dq ? tr("Nothing matches") : tr("No posts yet")} body={tr("Add posts on the Import page: from a social media export or by hand.")} />
        ) : (
          <>
            {data.items.map((p) => (
              <button key={p.id} onClick={() => setSel((m) => toggle(m, p.id, true))} aria-pressed={sel.has(p.id)} data-testid="pick-item" className={`block w-full rounded-md border px-3 py-2 text-start ${sel.has(p.id) ? "border-accent bg-accent/8" : "border-line hover:border-line-strong"}`}>
                <div className="flex gap-2 text-xs text-muted"><span className="text-accent">{platformLabel(p.platform)}</span>{p.account && <span>@{p.account.handle}</span>}<span>{p.posted_at_utc ? formatTime(p.posted_at_utc, zone) : tr("no date")}</span>{used.post?.has(p.id) && <span className="ms-auto text-faint">{tr("on the board")}</span>}</div>
                <div dir="auto" className="mt-0.5 line-clamp-2 text-[13px]">{p.text || p.title || tr("No text")}</div>
              </button>
            ))}
            {data.total > data.items.length && limit < 500 && <button className="btn btn-sm mx-auto flex" onClick={() => setLimit((l) => Math.min(500, l + 100))}>{tx("Show more ({0} of {1})", data.items.length, data.total)}</button>}
          </>
        )}
      </div>
      <Footer n={sel.size} onClose={onClose} onAdd={() => onAdd([...sel.keys()].map((id) => ({ type: "post", ref_id: id, data: {} })))} />
    </Modal>
  );
}

export function PersonDialog({ onClose, onAdd }: P) {
  const { data: accounts } = useAccounts();
  const [ref, setRef] = useState("");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [role, setRole] = useState("");
  const ok = !!(ref || name.trim() || handle.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) onAdd([{ type: "person", ref_id: ref ? Number(ref) : null, data: { name: name.trim(), handle: ref ? "" : handle.trim(), role: role.trim() } }]);
  };
  return (
    <Modal title={tr("Add a person")} onClose={onClose} width={460}>
      <form className="space-y-3" onSubmit={submit}>
        {!!accounts?.length && (
          <label className="block"><span className="label">{tr("Account you saved (optional)")}</span>
            <select className="input" value={ref} onChange={(e) => setRef(e.target.value)}>
              <option value="">{tr("None, type the details")}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{platformLabel(a.platform)} · @{a.handle}{a.display_name && ` (${a.display_name})`}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">{tx("Name{0}", ref && tr(" (leave empty to use the account's name)"))}</span><input autoFocus className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="person-name" /></label>
        {!ref && <label className="block"><span className="label">{tr("Handle (optional)")}</span><input className="input" value={handle} maxLength={200} onChange={(e) => setHandle(e.target.value)} placeholder={tr("@name")} /></label>}
        <label className="block"><span className="label">{tr("Role (optional)")}</span><input className="input" value={role} maxLength={200} onChange={(e) => setRole(e.target.value)} placeholder={tr("Witness, account owner…")} data-testid="person-role" /></label>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn btn-primary" disabled={!ok} data-testid="dialog-add">{tr("Add to board")}</button>
        </div>
      </form>
    </Modal>
  );
}

export function LinkDialog({ onClose, onAdd, used }: P) {
  const zone = useDisplayZone();
  const { data } = useQuery({ queryKey: ["captures", "board"], queryFn: () => get<{ total: number; items: CaptureRecord[] }>("/api/collect/captures?limit=500") });
  const captures = data?.items;
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [q, setQ] = useState("");
  const clean = useMemo(() => safeUrl(url), [url]);
  const list = (captures ?? []).filter((c) => `${c.title} ${c.url}`.toLowerCase().includes(q.toLowerCase())).slice(0, 100);
  return (
    <Modal title={tr("Add a link")} onClose={onClose} width={600}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (clean) onAdd([{ type: "link", ref_id: null, data: { url: clean, title: title.trim() } }]); }}>
        <label className="block"><span className="label">{tr("Web address")}</span><input autoFocus className="input" value={url} maxLength={4000} onChange={(e) => setUrl(e.target.value)} placeholder={tr("https://")} data-testid="link-url" /></label>
        {url.trim() && !clean && <p className="text-xs text-danger">{tr("This is not a web address (http or https).")}</p>}
        <label className="block"><span className="label">{tr("Title (optional)")}</span><input className="input" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="flex items-center justify-end gap-2">
          <span className="flex-1 text-xs text-muted">{tr("The page is not opened. To keep a copy of it, save it on the Import page first.")}</span>
          <button className="btn btn-primary" disabled={!clean} data-testid="dialog-add">{tr("Add to board")}</button>
        </div>
      </form>
      {!!captures?.length && (
        <div className="mt-5 border-t border-line pt-4">
          <div className="mb-2 text-[13px] font-semibold">{tr("Or choose a saved page")}</div>
          {captures.length > 8 && <input className="input mb-2" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search saved pages")} aria-label={tr("Search saved pages")} />}
          <div className="max-h-60 space-y-1.5 overflow-y-auto">
            {list.map((c) => (
              <button key={c.id} className="block w-full rounded-md border border-line px-3 py-2 text-start hover:border-line-strong" onClick={() => onAdd([{ type: "link", ref_id: c.id, data: {} }])} data-testid="pick-item">
                <div className="truncate text-[13px]">{c.title || c.final_url || c.url}</div>
                <div className="truncate text-xs text-muted">{formatTime(c.captured_at, zone)} · {c.final_url || c.url}{used.link?.has(c.id) && tr(" · on the board")}</div>
              </button>
            ))}
            {!list.length && <p className="text-xs text-muted">{tr("Nothing matches.")}</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}

export const addedText = (n: number) => tr("{0} added", plural(n, "card"));
