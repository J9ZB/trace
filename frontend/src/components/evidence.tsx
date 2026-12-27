import { useState } from "react";
import { AudioLines, Box, File, FileText, Film, Globe, Image as ImageIcon, type LucideIcon } from "lucide-react";
import type { EvidenceKind } from "@/lib/api";
import { caseUrl } from "@/lib/caseSwitch";
import { tr } from "@/lib/i18n";

const KIND_ICON: Record<string, LucideIcon> = {
  image: ImageIcon,
  video: Film,
  audio: AudioLines,
  document: FileText,
  webcapture: Globe,
  model3d: Box,
  other: File,
};

const KIND_COLOR: Record<string, string> = {
  image: "bg-blue/15 text-blue",
  video: "bg-accent/15 text-accent",
  audio: "bg-warn/15 text-warn",
  document: "bg-raised text-muted",
  webcapture: "bg-blue/15 text-blue",
  model3d: "bg-danger/15 text-danger",
  other: "bg-raised text-faint",
};

const KIND_NAME: Record<string, string> = {
  image: tr("image"), video: tr("video"), audio: tr("audio"), document: tr("document"), webcapture: tr("saved page"), model3d: tr("3D model"), other: tr("other file"),
};

export const kindName = (kind: string) => KIND_NAME[kind] ?? kind;

export function KindChip({ kind }: { kind: string }) {
  return <span className={`chip ${KIND_COLOR[kind] ?? KIND_COLOR.other}`}>{kindName(kind)}</span>;
}

export function KindIcon({ kind, className = "h-5 w-5" }: { kind: EvidenceKind | string; className?: string }) {
  const Icon = KIND_ICON[kind] ?? File;
  return <Icon className={className} strokeWidth={1.5} />;
}

/** Thumbnail from analysis (derived file), or the kind icon when there is none. */
export function Thumb({ id, kind, hasThumb, className = "", fit = "cover" }: { id: number; kind: string; hasThumb: boolean; className?: string; fit?: "cover" | "contain" }) {
  const [failed, setFailed] = useState(false);
  if (!hasThumb || failed)
    return (
      <div className={`flex items-center justify-center bg-raised text-faint ${className}`}>
        <KindIcon kind={kind} className="h-7 w-7" />
      </div>
    );
  return (
    <img
      src={caseUrl(`/api/evidence/${id}/thumb`)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={`bg-raised ${fit === "cover" ? "object-cover" : "object-contain"} ${className}`}
    />
  );
}

/** Collapsible JSON viewer for raw tool output. */
export function JsonTree({ data, filter = "" }: { data: unknown; filter?: string }) {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const entries = Object.entries(data as Record<string, unknown>);
    // flat tag dictionaries (ExifTool) are grouped by "Group:" prefix
    const flat = entries.every(([, v]) => v === null || typeof v !== "object");
    if (flat && entries.some(([k]) => k.includes(":"))) return <GroupedTags entries={entries} filter={filter} />;
  }
  return <Node name={null} value={data} depth={0} filter={filter} />;
}

function GroupedTags({ entries, filter }: { entries: [string, unknown][]; filter: string }) {
  const f = filter.toLowerCase();
  const groups = new Map<string, [string, unknown][]>();
  for (const [k, v] of entries) {
    if (f && !`${k} ${String(v)}`.toLowerCase().includes(f)) continue;
    const [g, name] = k.includes(":") ? [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)] : ["", k];
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push([name, v]);
  }
  if (groups.size === 0) return <div className="text-xs text-faint">{tr("No matching tags")}</div>;
  return (
    <div className="space-y-2">
      {[...groups.entries()].map(([g, items]) => (
        <details key={g} open className="rounded-md border border-line">
          <summary className="cursor-pointer bg-panel-2 px-3 py-1.5 text-xs font-medium select-none">
            {g || tr("(no group)")} <span className="text-faint">· {items.length}</span>
          </summary>
          <table className="w-full text-xs">
            <tbody>
              {items.map(([k, v]) => (
                <tr key={k} className="border-t border-line align-top">
                  <td className="w-2/5 px-3 py-1 text-muted">{k}</td>
                  <td className="mono px-3 py-1 break-all">{typeof v === "string" ? v : JSON.stringify(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </div>
  );
}

function Node({ name, value, depth, filter }: { name: string | null; value: unknown; depth: number; filter: string }) {
  const label = name !== null ? <span className="text-muted">{name}: </span> : null;
  if (value === null || typeof value !== "object") {
    if (filter && !`${name ?? ""} ${String(value)}`.toLowerCase().includes(filter.toLowerCase())) return null;
    return (
      <div className="mono py-0.5 break-all" style={{ paddingInlineStart: depth * 14 }}>
        {label}
        <span className={typeof value === "string" ? "text-ok" : "text-blue"}>{JSON.stringify(value)}</span>
      </div>
    );
  }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  return (
    <details open={depth < 2} style={{ paddingInlineStart: depth * 14 }}>
      <summary className="mono cursor-pointer py-0.5 select-none">
        {label}
        <span className="text-faint">{Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}</span>
      </summary>
      {entries.map(([k, v]) => (
        <Node key={k} name={k} value={v} depth={1} filter={filter} />
      ))}
    </details>
  );
}
