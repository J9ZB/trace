import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { tr } from "@/lib/i18n";

export interface Column<T> {
  key: string;
  label: string;
  /** cell content; defaults to String(row[key]) */
  render?: (row: T) => ReactNode;
  /** value used for sorting and filtering; defaults to row[key] */
  value?: (row: T) => string | number | boolean | null | undefined;
  className?: string;
  title?: string;
}

/** Client-side sortable + filterable table (fine for the few thousand rows a case has). */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  toolbar,
  empty = tr("No rows"),
  testId,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (r: T) => string | number;
  onRowClick?: (r: T) => void;
  toolbar?: ReactNode;
  empty?: string;
  testId?: string;
}) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [desc, setDesc] = useState(false);
  const [filter, setFilter] = useState("");

  const valueOf = (c: Column<T>, r: T) => (c.value ? c.value(r) : (r as Record<string, unknown>)[c.key] as string | number | boolean | null | undefined);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let out = f ? rows.filter((r) => columns.some((c) => String(valueOf(c, r) ?? "").toLowerCase().includes(f))) : rows;
    if (sortKey) {
      const c = columns.find((x) => x.key === sortKey)!;
      out = [...out].sort((a, b) => {
        const va = valueOf(c, a);
        const vb = valueOf(c, b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1; // nulls last regardless of direction
        if (vb == null) return -1;
        const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
        return desc ? -cmp : cmp;
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, columns, sortKey, desc, filter]);

  const clickHeader = (k: string) => {
    if (sortKey === k) setDesc(!desc);
    else {
      setSortKey(k);
      setDesc(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute top-2 start-2.5 h-4 w-4 text-faint" />
          <input className="input ps-8" placeholder={tr("Filter rows…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <span className="text-xs text-faint">
          {shown.length === rows.length ? tr("{0} rows", rows.length) : tr("{0} of {1} rows", shown.length, rows.length)}
        </span>
        <div className="flex-1" />
        {toolbar}
      </div>
      <div className="panel max-h-[calc(100vh-380px)] min-h-40 overflow-auto">
        <table className="w-full text-start text-xs" data-testid={testId}>
          <thead className="sticky top-0 z-[1] bg-panel-2 text-xs text-faint">
            <tr>
              {columns.map((c) => (
                <th key={c.key} className="px-3 py-2 font-medium whitespace-nowrap" title={c.title}>
                  <button className="flex items-center gap-1 hover:text-fg" onClick={() => clickHeader(c.key)}>
                    {c.label}
                    {sortKey === c.key && (desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-10 text-center text-faint">{empty}</td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={`border-t border-line ${onRowClick ? "cursor-pointer hover:bg-raised" : ""}`}>
                {columns.map((c) => (
                  <td key={c.key} className={`px-3 py-1.5 whitespace-nowrap ${c.className ?? ""}`}>
                    {c.render ? c.render(r) : String(valueOf(c, r) ?? "—")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
